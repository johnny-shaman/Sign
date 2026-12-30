`option.ms — 組み立てと結合の宣言。コンパイラ（sign-cc.js）が読む。プログラムへは入らない。`
`コンパイラが出すのは ASM の字面まで。as と ld は、的のメーカーか配布元の道具をここで名指しする。`
`as には「-o 目的 元」、ld には「-o 目的 元 …」を後ろに付けて呼ぶ。run は組んだ物を走らせる時の頭に付ける。`
`host は、コンパイラを走らせている機械から上の道具へ届く道（その機械に道具が在るなら書かない）。`

#option :
	target : `x64`
	host :
		win32 : [`wsl` `-d` `Ubuntu-24.04` `--exec`]
	targets :
		x64 :
			as : [`as`]
			ld : [`ld`]
			run : [`env`]
		aarch64 :
			as : [`clang` `--target=aarch64-linux-gnu` `-c`]
			ld : [`ld.lld`]
			run : [`qemu-aarch64`]
