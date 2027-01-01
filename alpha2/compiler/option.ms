`option.ms — 組み立てと結合の宣言。コンパイラ（sign-cc.js）が読む。プログラムへは入らない。`
`コンパイラが出すのは ASM の字面まで。as と ld は、的のメーカーか配布元の道具をここで名指しする。`
`as には「-o 目的 元」、ld には「-o 目的 元 …」を後ろに付けて呼ぶ。run は組んだ物を走らせる時の頭に付ける。`
`layer は的の機械が持つ物（0 bare、1 alloc、2 fpu、3 simd、4 std）。0 と 1 は浮動小数点が無いので、プレフィックスの無い数は 64 bit の整数になる。`
`host は、コンパイラを走らせている機械から上の道具へ届く道（その機械に道具が在るなら書かない）。`

#option :
	target : `x64`
	layer : 4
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
