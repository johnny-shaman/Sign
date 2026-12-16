`option.ms — このフォルダの組み立て宣言 (リンクスクリプトの形)`
`*.ms 形式は yaml と同等表現: 字下げの構造・列・スカラーで、`
`コンパイラオプションやリンカ、対象アーキテクチャの記述も担える。`
`driver が読む物で、プログラムへは撒かない。entry は入口のファイル、`
`modules は @~ で撒く順 (先勝ちなので順序は意味を持つ)、exports は`
`このフォルダが約束する出口の名前。main.sn の @~ 行と一致する事を`
`driver が確かめ、食い違えば大きな声で止まる。options は driver の`
`既定 (明示の CLI が勝つ)、linker/targets は IR の頭に名指しされる。`

#option:
	entry: `main`
	modules: [`tools` `lexer` `parser` `front` `codegen` `llvm` `phaseio`]
	exports: [`bytes` `bytesNF` `ir`]
	options:
		target: `wasm`
		mode: `split`
	linker:
		cc: `clang`
		args: [`-O2` `-lpthread` `-lm`]
	targets:
		x64:
			triple: `x86_64-pc-linux-gnu`
			datalayout: `e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128`
		aarch64:
			triple: `aarch64-unknown-linux-gnu`
			datalayout: `e-m:e-i8:8:32-i16:16:32-i64:64-i128:128-n32:64-S128`
		riscv64:
			triple: `riscv64-unknown-elf`
			datalayout: `e-m:e-p:64:64-i64:64-i128:128-n64-S128`
		wasm:
			triple: `wasm32-unknown-unknown`
