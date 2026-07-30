# vendor

three.js 0.185.1 の同梱ぶん（MIT / LICENSE.three 参照）。

- three.module.js … ビルド済み本体
- addons/ … src が import する examples/jsm のうち、推移的依存を含む 17 ファイルのみ

外部ネットワークに依存させないため CDN は使わず同梱している。
three を更新するときは node_modules から同じ構成で入れ替えること。
