/**
 * レンダラとポストプロセス鎖。
 *
 * AC4/fA の工業地帯ルックは
 *   HDR 描画
 *     → ブルーム（しきい値 1.0 超え＝推進炎と発光体だけ）
 *     → GradePass（放射ブラー/色収差 → 微シャープ → 露出 → ACES →
 *                  黒レベル → S カーブ → スプリットトーン → 彩度 → ビネット → グレイン）
 *     → OutputPass（sRGB エンコードのみ）
 *     → SMAA
 * で作る。
 *
 * 要点は «グレードをトーンマップの後ろに置く» こと。HDR リニアのまま
 * コントラストを掛けても黒は締まらず、フォグと相まって眠い絵になる。
 * 深い黒・飛んだハイライト・狭い彩度は表示参照空間でしか作れない。
 *
 * 速度連動モーションブラー（GradePass 内・追加パス無し）:
 *   放射（ズーム）ブラー。歩行/低速では gate が立たず実質 0、巡航ブーストで軽く、
 *   OB / QB 直後の一瞬で強くなる。画面中心（自機・レティクル）は radius マスクで
 *   常に保護する。速度バッファ方式は draw call 律速のこのシーンでは高すぎるため
 *   採用していない（GTAO の前例と同じ理由）。`?mblur=0` で無効化でき、無効時は
 *   元の放射ブラー/色収差の数式と数値的に完全一致する。品質段階（QUALITY_LEVELS）
 *   と連動してサンプル数 8〜12 を上下させる。
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { clamp01, damp } from './util.js';

/**
 * 速度感・被弾・グレーディングをまとめて処理する仕上げパス。
 *
 * 入力は HDR リニア。このパスの中で
 *   露出 → 微シャープ → ACES(fitted) → 表示参照空間でのグレード
 * まで済ませ、後段の OutputPass は sRGB エンコードだけを担当する
 * （そのため Engine 側で renderer.toneMapping = NoToneMapping にしている）。
 *
 * トーンマップ後にコントラスト／黒レベル／スプリットトーンを掛けるのが要点。
 * HDR リニアのまま contrast を掛けても «黒が締まらない» ため、
 * AC4/fA の「深い黒＋飛んだハイライト」は表示参照空間でしか作れない。
 */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uSpeed: { value: 0 }, // 0..1 正規化速度
    uOverBoost: { value: 0 },
    uDamage: { value: 0 },
    uHeal: { value: 0 },
    uVignette: { value: 0.36 },
    uGrain: { value: 0.016 },
    uChroma: { value: 1.0 },
    uAspect: { value: 1.777 },
    uTexel: { value: new THREE.Vector2(1 / 1600, 1 / 900) },
    // --- 速度連動モーションブラー（追加分。既存の放射ブラー/色収差ループには
    // 手を触れず、同じループに «追加項» として合成する） ---
    // uMblurEnabled=0 かつ uMblurTaps=10 のとき、下の合成式は数値的に元の
    // 実装と完全に一致する（?mblur=0 が既存見た目と一致することの根拠）。
    uMblurEnabled: { value: 1 },
    uMblurTaps: { value: 10 },
    uQbPulse: { value: 0 },
    uExposure: { value: 1.0 },
    uSharpen: { value: 0.42 },
    // カラーキー：影は鋼色（寒）、ハイライトはナトリウム灯色（暖）に強く二極化する。
    // アートディレクター指摘（«単色のグレー〜白»）を受け、前回の 0.90/0.965/1.10 と
    // 1.045/1.005/0.935 は色差が浅すぎて «キャスト» になっていなかった。彩度その
    // ものは上げず、影とハイライトの色相を明確に分けることでキーを作る。
    uShadowTint: { value: new THREE.Color(0.80, 0.90, 1.16) },
    uHighlightTint: { value: new THREE.Color(1.08, 1.01, 0.88) },
    uSaturation: { value: 0.82 },
    // 復旧メモ：露出 6.0 のまま S カーブを浅く（0.17）・黒レベル 0 にしていたため
    // コンクリートもメックも紙白に張り付いていた。露出を大きく落とした分、
    // ここでミッドと黒を締め直す。空だけが飛ぶのは «露出そのもの» ではなく
    // 空の実際の輝度（ヘイズ・太陽ディスク）が他より数段明るいことで作る。
    // アートディレクター指摘：黒点が実質存在せず、機体の陰影面も中間グレー止まり
    // だった。コントラスト・ガンマ・黒レベルをまとめて深くし、実際に沈む黒を作る。
    uContrast: { value: 0.44 }, // S カーブの強さ 0..1（ミッドを締めて濃淡を作る）
    uGamma: { value: 1.24 }, // >1 でミッドを沈める（コンクリートを 0.45〜0.60 域へ）
    uBlack: { value: 0.085 }, // 黒レベルの切り上げ（浮いた黒を切り落として «沈む黒» に）
    uLift: { value: 0.0 }, // 黒はキャスト影専用。持ち上げ無し。
    // CP8 で黒潰れ率が 7〜10% まで上がり過ぎた対策。uBlack の単純な引き下げだけだと
    // キーの寒色オーバーキャストが薄まるので、ここでは «真っ黒に張り付いた画素だけ»
    // を寒色（uShadowTint と同系統）で持ち上げる。中間調・ハイライトには一切
    // 効かないよう輝度でごく狭くゲートする（ミッド p50 は不変を確認済み）。
    uShadowLift: { value: 0.05 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uTime, uSpeed, uOverBoost, uDamage, uHeal;
    uniform float uVignette, uGrain, uChroma, uAspect;
    uniform float uExposure, uSharpen;
    uniform float uSaturation, uContrast, uGamma, uBlack, uLift, uShadowLift;
    uniform float uMblurEnabled, uMblurTaps, uQbPulse;
    uniform vec2 uTexel;
    uniform vec3 uShadowTint, uHighlightTint;
    varying vec2 vUv;

    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

    float hash(vec2 p) {
      p = fract(p * vec2(443.897, 441.423));
      p += dot(p, p.yx + 19.19);
      return fract((p.x + p.y) * p.x);
    }

    // --- ACES（Stephen Hill の fitted RRT+ODT）。表示参照 0..1 を返す ---
    vec3 acesFitted(vec3 c) {
      const mat3 IN = mat3(
        0.59719, 0.07600, 0.02840,
        0.35458, 0.90834, 0.13383,
        0.04823, 0.01566, 0.83777);
      const mat3 OUT = mat3(
         1.60475, -0.10208, -0.00327,
        -0.53108,  1.10813, -0.07276,
        -0.07367, -0.00605,  1.07602);
      // three.js の ACESFilmicToneMapping と同じ 0.6 の «中間グレー合わせ»。
      // これを省くと露出が約 1 段沈むので、toneMappingExposure の意味を揃える。
      vec3 v = IN * (c / 0.6);
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return clamp(OUT * (a / b), 0.0, 1.0);
    }

    void main() {
      vec2 uv = vUv;
      vec2 center = vec2(0.5);
      vec2 toCenter = uv - center;
      float radius = length(toCenter * vec2(uAspect, 1.0));

      // --- 速度に応じた放射ブラー（スピードライン。元の実装） ---
      float speedMix = uSpeed * uSpeed;
      float legacyBlur = 0.012 * speedMix + 0.030 * uOverBoost;
      // 色収差はスピード駆動のみ。静止時にフロア値を持たせると SMAA で拾えない
      // 極細ジオメトリ（ケーブル・トラス・手すり）のエイリアスが常時 R/B に
      // 分離してしまい、ちらつく色付きの破線に見える。
      // uMblur* には一切依存しないので ?mblur=0 でも変化しない。
      float ca = (0.0062 * speedMix + 0.0095 * uOverBoost) * uChroma * smoothstep(0.10, 1.0, radius);

      // --- ここから追加：本来のモーションブラー（速度連動・3 段階） ---
      // 歩行〜低速では 0（gate が立たない）、巡航ブーストで軽く、
      // OB / QB 直後の一瞬だけ強くする。中心（自機・レティクル）は
      // smoothstep(0.08, 0.85, radius) で必ず保護する。
      float gate = smoothstep(0.12, 0.26, uSpeed);
      float mblurExtra = uMblurEnabled * (gate * gate * 0.018 + uOverBoost * 0.055 + uQbPulse * 0.050);
      float blurAmount = (legacyBlur + mblurExtra) * smoothstep(0.08, 0.85, radius);

      vec3 color = vec3(0.0);
      float weightSum = 0.0;
      const int MAX_TAPS = 12;
      // 低速でブラー・色収差とも無視できるレベルなら、ループそのものをスキップする
      // （要件どおり «サンプリングループごとスキップ»。歩行/低速で確実に無効）。
      // uMblurEnabled=0 のときは早期リターンを取らせず、必ず元と同じ 10 タップ
      // ループを通す（?mblur=0 で bit レベルの一致を保証するため）。
      if (uMblurEnabled > 0.5 && blurAmount < 0.0004 && ca < 0.0004) {
        color = texture2D(tDiffuse, uv).rgb;
      } else {
        float tapsF = max(uMblurTaps, 2.0);
        // ディザ：タップ間隔をわずかにずらしてバンディングを防ぐ。
        // uMblurEnabled=0 のとき jitter は必ず 0 になり、下のループは
        // t = i/(taps-1)（taps=10 固定）という元の実装と数値的に一致する。
        float jitter = (hash(uv * 823.0 + fract(uTime) * 91.7) - 0.5) * uMblurEnabled;
        for (int i = 0; i < MAX_TAPS; i++) {
          if (float(i) >= tapsF) break;
          float t = clamp((float(i) + jitter * 0.6) / max(tapsF - 1.0, 1.0), 0.0, 1.0);
          float w = 1.0 - t * 0.72;
          vec2 offset = -toCenter * blurAmount * t;
          // --- 色収差：赤と青を放射方向に僅かにずらす ---
          vec2 p = uv + offset;
          float r = texture2D(tDiffuse, p + toCenter * ca).r;
          float g = texture2D(tDiffuse, p).g;
          float b = texture2D(tDiffuse, p - toCenter * ca).b;
          color += vec3(r, g, b) * w;
          weightSum += w;
        }
        color /= weightSum;
      }

      // --- 軽いアンシャープマスク：工業ディテールの輪郭を立たせる ---
      // 高速時はブラーを潰さないよう自動的に弱める
      float sharpAmt = uSharpen * (1.0 - smoothstep(0.25, 0.9, uSpeed));
      if (sharpAmt > 0.001) {
        vec3 n = texture2D(tDiffuse, uv + vec2(uTexel.x, 0.0)).rgb
               + texture2D(tDiffuse, uv - vec2(uTexel.x, 0.0)).rgb
               + texture2D(tDiffuse, uv + vec2(0.0, uTexel.y)).rgb
               + texture2D(tDiffuse, uv - vec2(0.0, uTexel.y)).rgb;
        vec3 hi = color - n * 0.25;
        // ハイライト周りのリンギングを抑えるためレンジを制限
        color += clamp(hi, -0.35, 0.35) * sharpAmt;
        color = max(color, 0.0);
      }

      // --- 露出 → トーンマップ（ここから表示参照空間） ---
      color *= uExposure;
      // オーバーブースト時は青白く焼ける（HDR 側で足してブルームの後に効かせる）
      color += vec3(0.06, 0.11, 0.22) * uOverBoost;
      vec3 c = acesFitted(color);

      // --- 黒レベル：持ち上がった黒を切り落として «沈む黒» を作る ---
      // CP8 の反省：uBlack 以下の «幅を持った暗部レンジ全体» が一律 0 へ
      // 押し潰され、これが黒潰れ率 7〜10% の主因だった（同じ 0 に積み上がる）。
      // クリップそのものは残すが（真に暗い画素は依然として黒に沈める）、
      // クリップ «前» の輝度を dark に確保しておき、後段のリフトで
      // カットオフぎりぎりの画素だけをなだらかに救い出す。
      float preBlackLuma = dot(c, LUMA);
      c = clamp((c - uBlack) / max(1.0 - uBlack, 1e-4), 0.0, 1.0);

      // --- S カーブ（0 と 1 を保つのでハイライトが割れない） ---
      c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
      // ミッドをわずかに落とす
      c = pow(c, vec3(uGamma));

      // --- シャドウリフト：黒潰れの «カットオフ際» だけを寒色で救い出す ---
      // クリップ «後» の輝度（常に 0）ではなく «前» の輝度で重みを作るのが要点。
      // 前者だと黒潰れ画素は全員同じ 0 になっているため、リフトが全員に
      // 均一に効いて «平らな持ち上げ» になり、黒潰れ率が 0% まで飛んで
      // しまう（一度実測して確認済み）。後者ならカットオフに近い画素
      // （元々ほぼ中間調寄りだった画素）ほど強く救われ、本当に深い黒
      // （洞・機体下面など）はほぼ持ち上げず沈んだまま残る＝黒は潰れすぎず、
      // かつ完全には消えない。色は uShadowTint と同系統の寒色にして、
      // CP8 のカラーキーを強化する方向にする（グレーに戻さない）。
      float liftWeight = 1.0 - smoothstep(0.0, uBlack * 0.85, preBlackLuma);
      c += uShadowTint * uShadowLift * liftWeight;

      // --- スプリットトーン：影を寒色、ハイライトを温色に ---
      float l = dot(c, LUMA);
      float shadowWeight = 1.0 - smoothstep(0.0, 0.38, l);
      float highlightWeight = smoothstep(0.42, 0.95, l);
      c *= mix(vec3(1.0), uShadowTint, shadowWeight * 0.62);
      c *= mix(vec3(1.0), uHighlightTint, highlightWeight * 0.58);

      // --- 彩度（狭く沈んだ工業パレット） ---
      // 暗部はさらに脱色する。AC4 の影はほぼ無彩色で、ここが色付くと
      // 途端に «安い» 絵になる。
      l = dot(c, LUMA);
      float satAmt = uSaturation * mix(0.62, 1.0, smoothstep(0.03, 0.30, l));
      c = mix(vec3(l), c, satAmt);
      c += uLift;

      // 被弾フラッシュ / 修復フラッシュ
      c = mix(c, vec3(0.86, 0.08, 0.05), uDamage * 0.46);
      c = mix(c, vec3(0.14, 0.78, 0.50), uHeal * 0.22);

      // --- ビネット ---
      float vig = 1.0 - uVignette * smoothstep(0.38, 1.30, radius) * 0.62;
      c *= vig;

      // --- フィルムグレイン（中〜暗部にだけ薄く） ---
      float grain = hash(uv * vec2(1920.0, 1080.0) + fract(uTime) * 137.0) - 0.5;
      c += grain * uGrain * (0.25 + 0.75 * (1.0 - smoothstep(0.02, 0.55, l)));

      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }
  `,
};

export class Engine {
  constructor(canvas, { quality = 'high' } = {}) {
    this.canvas = canvas;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false, // SMAA を後段で掛ける
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // トーンマップは GradePass の中で自前の ACES(fitted) を掛けるため、
    // OutputPass には sRGB エンコードだけをさせる。
    // toneMappingExposure は «露出» のレバーとしてそのまま生かし、毎フレーム
    // GradePass の uExposure へ流し込む。
    this.renderer.toneMapping = THREE.NoToneMapping;
    // AC4/fA の «キー» は明確にオーバー。空は紙白近くまで飛ばし、
    // ヒストグラムの重心を上 1/3 に置く。
    // 復旧メモ：6.0 は空だけでなくコンクリート・機体まで ACES の圧縮域に
    // 押し込み、画面全体が白飛びしていた（黒レベル/コントラスト未調整のまま
    // 露出だけ上げて中断）。2.05 まで落とし、代わりに黒レベル・S カーブ・
    // 太陽光で締め直す。空が飛ぶのは実際の空の輝度（ヘイズ＋太陽）が
    // 地上より数段明るいことで担保する。
    this.renderer.toneMappingExposure = 2.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 9000);
    this.camera.position.set(0, 20, 60);

    this.clock = new THREE.Clock();
    this.elapsed = 0;
    this.quality = quality;
    // 極細ジオメトリ（ケーブル・トラス・手すり）のエイリアスは、SMAA がグレード
    // «後» の 1 パスだけでは再構成しきれないサブピクセル被覆率が原因。
    // コンポーザ内部だけ 1.5× で描いて最後にダウンサンプルすることで、SMAA 自体
    // にも多くの手掛かりを与え、ダウンサンプルの平均化そのものも AA として効く。
    // 1.5× は AO（GTAO の depth/normal 再描画）と合わせると 52fps まで落ち、
    // 50fps の床に対して余裕が無さすぎたため 1.25× に後退させた。
    this.superSample = quality === 'high' ? 1.25 : 1.0;

    // URL クエリで品質を上書きできる（性能計測と低スペック環境向け）
    //   ?ao=0  AO 無効 / ?ss=1.0 内部解像度固定 / ?adaptive=0 動的解像度停止
    this._q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    if (this._q.get('ss')) this.superSample = Number(this._q.get('ss'));
    this.aoEnabled = this._q.get('ao') !== '0';
    // ?mblur=0 でモーションブラーを完全に無効化（他担当がジオメトリを
    // 判断する際にブラーを切れるようにするための計測用スイッチ）。
    this.mblurEnabled = this._q.get('mblur') !== '0';

    this._buildComposer();
    this._bindResize();

    // グレードパスへ渡す外部状態
    this.grade = {
      speed: 0,
      overBoost: 0,
      damage: 0,
      heal: 0,
      shake: 0,
    };
    this._shakeOffset = new THREE.Vector3();
    this._smoothSpeed = 0;
    this._qbSmooth = 0;

    // 動的解像度。高解像度ディスプレイでは AO + スーパーサンプリングが重すぎるため、
    // 実測フレーム時間を見て内部作業解像度だけを上下させる（HUD と最終出力は常に等倍）。
    this.adaptiveQuality = this._q.get('adaptive') !== '0';
    // アセンブルのプレビュー中など、一時的に止めたあと元に戻すための既定値。
    // `?adaptive=0` で固定して撮影しているときに勝手に有効化しないため。
    this.adaptiveQualityDefault = this.adaptiveQuality;
    this.qualityLevel = 0;
    this._perfAccum = 0;
    this._perfFrames = 0;
    this._perfCooldown = 2.5; // 起動直後のシェーダコンパイル分は判定に混ぜない
  }

  /**
   * 品質段階。上に行くほど軽い。
   *
   * 実測（1600x900 / RTX 4060）: AO 有 36.8fps ↔ AO 無 60fps。
   * しかも 1600x900 と 1920x1080 で fps が変わらなかった＝フラグメント律速ではなく
   * **draw call 律速**。GTAO はシーン全体を depth/normal でもう一度サブミットするので、
   * 2400 draw calls のこのシーンでは解像度を落としても全く効かない。
   * したがって「解像度を下げる」より先に「AO を落とす」方が唯一効くレバーになる。
   */
  // mblurTaps: モーションブラーのサンプル数。GTAO/超解像とは独立した
  // フラグメント内コストのみなので draw call 律速には効かないが、
  // 品質段階が下がるほど律儀に絞って要件を満たす（8〜12 の範囲）。
  static QUALITY_LEVELS = [
    { ss: 1.25, ao: true, mblurTaps: 12 },
    { ss: 1.0, ao: true, mblurTaps: 10 },
    { ss: 1.25, ao: false, mblurTaps: 8 },
    { ss: 1.0, ao: false, mblurTaps: 8 },
    { ss: 0.85, ao: false, mblurTaps: 8 },
  ];

  /**
   * 実測 fps に応じて内部解像度を 1 段ずつ上下させる。
   * 下げる判断は速く（1.5 秒）、戻す判断は遅く（3 秒）してハンチングを防ぐ。
   */
  _updateAdaptiveQuality(dt) {
    if (!this.adaptiveQuality) return;
    this._perfAccum += dt;
    this._perfFrames++;
    if (this._perfCooldown > 0) this._perfCooldown -= dt;
    if (this._perfAccum < 0.75) return;

    const fps = this._perfFrames / this._perfAccum;
    this._perfAccum = 0;
    this._perfFrames = 0;
    if (this._perfCooldown > 0) return;

    const levels = Engine.QUALITY_LEVELS;
    if (fps < 50 && this.qualityLevel < levels.length - 1) {
      this._applyQualityLevel(this.qualityLevel + 1);
      this._perfCooldown = 1.5;
    } else if (fps > 58 && this.qualityLevel > 0) {
      this._applyQualityLevel(this.qualityLevel - 1);
      this._perfCooldown = 3.0; // 戻す判断は遅くしてハンチングを防ぐ
    }
  }

  _applyQualityLevel(index) {
    const level = Engine.QUALITY_LEVELS[index];
    if (!level) return;
    this.qualityLevel = index;
    this.setSuperSample(level.ss);
    if (this.aoPass) this.aoPass.enabled = level.ao && this.aoEnabled;
    // mblur=0 のときは常に taps=10 に固定し、元の実装と数値的に一致させる
    // （品質段階の変化で ?mblur=0 の見た目がズレないようにするため）。
    if (this.gradePass) {
      this.gradePass.uniforms.uMblurTaps.value = this.mblurEnabled ? level.mblurTaps : 10;
    }
  }

  /** 実ドロー先（キャンバス）解像度に対する、コンポーザ内部の作業解像度。 */
  _ssSize() {
    const drawing = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return {
      w: Math.max(1, Math.round(drawing.x * this.superSample)),
      h: Math.max(1, Math.round(drawing.y * this.superSample)),
    };
  }

  _buildComposer() {
    const { w, h } = this._ssSize();
    const renderTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, // HDR を保持してブルームを綺麗に出す
      samples: this.quality === 'high' ? 4 : 0,
      colorSpace: THREE.LinearSRGBColorSpace,
    });

    this.composer = new EffectComposer(this.renderer, renderTarget);
    // ピクセル比はここでは掛けない（w/h に既に devicePixelRatio ×
    // superSample を織り込み済み）。最終パスが画面へ書き戻す際、実キャンバス
    // 解像度（renderer.setSize で決まる、より小さいサイズ）へ自動的に
    // ダウンサンプルされる。
    this.composer.setPixelRatio(1);

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    // --- AO：接地・接触を作る（RenderPass の直後、Bloom の前） ---
    this.aoPass = new GTAOPass(this.scene, this.camera, w, h);
    this.aoPass.output = GTAOPass.OUTPUT.Default;
    // 既定の radius 0.25 はこのスケール（機体 11.5m・構造物 320m）では
    // ほぼ無効。接地際が読める程度に世界単位で広げる。
    // 実測: AO 有効時 36.8fps / 無効時 60fps。GTAO が突出して重い。
    // 接地感は手放せないので、サンプル数を落として半解像度で走らせる。
    this.aoPass.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1.4, thickness: 1.0, scale: 1.05, samples: 8 });
    this.aoPass.updatePdMaterial({ lumaPhi: 8, depthPhi: 1.6, normalPhi: 3.2, radius: 6, rings: 3, samples: 12 });
    if (this.aoEnabled) {
      this.composer.addPass(this.aoPass);
      this._applyAoScale();
    }

    // AC4 のブルームは推進炎・発光体だけを焼く。しきい値を 1.0 より上に置いて
    // 空やコンクリートのハイライトが画面全体を白ませないようにする。
    // 復旧メモ：空を紙白へ飛ばすために空シェーダ側の輝度を上げた結果、地平線
    // 付近の生値が 1.75 を超えてブルームに拾われ、巨大なハローが隣接する建物
    // シルエットへ滲んで画面全体を再び白ませていた。空の «地»（水平帯）はまだ
    // 拾わせず、太陽ディスクの閃光と推進炎（4〜6× 級）だけが確実に残る値まで
    // しきい値を上げる。
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.32, 0.30, 2.65);
    this.composer.addPass(this.bloomPass);

    this.gradePass = new ShaderPass(GradeShader);
    this.gradePass.uniforms.uAspect.value = w / h;
    this.gradePass.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.gradePass.uniforms.uMblurEnabled.value = this.mblurEnabled ? 1 : 0;
    this.gradePass.uniforms.uMblurTaps.value = this.mblurEnabled ? Engine.QUALITY_LEVELS[0].mblurTaps : 10;
    this.composer.addPass(this.gradePass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    if (this.quality === 'high') {
      this.smaaPass = new SMAAPass(w, h);
      this.composer.addPass(this.smaaPass);
    }
  }

  _bindResize() {
    const onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      const ss = this._ssSize();
      this.composer.setSize(ss.w, ss.h); // 内部の全パスがここで一括リサイズされる
      this.gradePass.uniforms.uAspect.value = ss.w / ss.h;
      this.gradePass.uniforms.uTexel.value.set(1 / ss.w, 1 / ss.h);
      this._applyAoScale();
    };
    window.addEventListener('resize', onResize);
    this.onResize = onResize;
  }

  /**
   * fps が床（50）を割ったときの避難ハッチ。スーパーサンプリング倍率を下げて
   * コンポーザを作り直す（1.5× → 1.25× など）。
   * @param {number} factor
   */
  setSuperSample(factor) {
    if (factor === this.superSample) return;
    this.superSample = factor;
    const ss = this._ssSize();
    this.composer.setSize(ss.w, ss.h);
    this.gradePass.uniforms.uAspect.value = ss.w / ss.h;
    this.gradePass.uniforms.uTexel.value.set(1 / ss.w, 1 / ss.h);
    this._applyAoScale(); // composer.setSize が AO も等倍に戻すので必ず後追いする
  }

  /**
   * AO だけ半解像度で走らせる。接触の陰りは低周波なので半分でも破綻せず、
   * GTAO の depth/normal 再描画とサンプリングのコストがおよそ 1/4 になる。
   * composer.setSize() が全パスを一括で戻してしまうため、その後に必ず呼ぶこと。
   */
  _applyAoScale() {
    if (!this.aoPass || !this.aoEnabled) return;
    const ss = this._ssSize();
    this.aoPass.setSize(Math.max(1, Math.round(ss.w * 0.5)), Math.max(1, Math.round(ss.h * 0.5)));
  }

  /** カメラを揺らす（着弾・発砲・爆発）。減衰は render() 側で行う。 */
  addShake(amount) {
    this.grade.shake = Math.min(this.grade.shake + amount, 1.6);
  }

  render(dt) {
    this.elapsed += dt;
    this._updateAdaptiveQuality(dt);
    const g = this.grade;

    // 速度は少し遅らせて追従させると「伸びる」感じが出る
    this._smoothSpeed = damp(this._smoothSpeed, clamp01(g.speed), 6, dt);

    const u = this.gradePass.uniforms;
    u.uTime.value = this.elapsed;
    u.uSpeed.value = this._smoothSpeed;
    u.uOverBoost.value = damp(u.uOverBoost.value, clamp01(g.overBoost), 5, dt);
    u.uDamage.value = g.damage;
    u.uHeal.value = g.heal;
    // QB のブラーキックは main.js を経由させず、engine 単体で完結させるため
    // window.__GAME__.mech.qbPulse を直接参照する（main.js は他所有のため編集不可）。
    let qbRaw = 0;
    if (typeof window !== 'undefined' && window.__GAME__ && window.__GAME__.mech) {
      qbRaw = window.__GAME__.mech.qbPulse || 0;
    }
    this._qbSmooth = damp(this._qbSmooth, clamp01(qbRaw), 9, dt);
    u.uQbPulse.value = this._qbSmooth;
    // 露出レバーは renderer.toneMappingExposure のまま扱えるようにする
    u.uExposure.value = this.renderer.toneMappingExposure;

    // ブルームは速度が乗るほど強く（推進炎が焼ける演出）
    this.bloomPass.strength = 0.32 + this._smoothSpeed * 0.16 + u.uOverBoost.value * 0.34;

    // 画面揺れをカメラに適用してから描画し、直後に戻す
    if (g.shake > 0.0005) {
      const s = g.shake;
      this._shakeOffset.set(
        (Math.random() * 2 - 1) * s * 0.42,
        (Math.random() * 2 - 1) * s * 0.42,
        (Math.random() * 2 - 1) * s * 0.20,
      );
      this.camera.position.add(this._shakeOffset);
      this.camera.rotateZ((Math.random() * 2 - 1) * s * 0.010);
    }

    this.renderer.info.reset();
    this.composer.render(dt);

    if (g.shake > 0.0005) {
      this.camera.position.sub(this._shakeOffset);
      g.shake = damp(g.shake, 0, 9, dt);
    }
    g.damage = damp(g.damage, 0, 7, dt);
    g.heal = damp(g.heal, 0, 5, dt);
  }
}
