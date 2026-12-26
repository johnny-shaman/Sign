`main.st — main.sn の手書きテスト (人間が書く *.st、比較リテラル命題)`
`bundle: tools+lexer+parser+front+codegen+llvm+phaseio+main (@~ 行を除いて連結)。公式 bundle は 2026-12-24 の READ-FAIL 治療で TS parser を通り、命題は実行系に乗る`
`入力 src は host が与える未定義入力。値定義 lexed..bytesNF はテスト実行でも評価される: src 無しでは lexed/stage1/inputs2/bytes/bytesNF は !_、tokens/names/defs/finalSig/defPats は番兵だけになる (open 席の実測。== で !_ は書けないので在る側だけ命題にする)`
`リテラルの生まれ (2026-12-24): 文字は 0u、語は 0r / 0b、普通の数は普通の数。タグ・id・長さと、.sn が生成する符号/バイト列は普通の数のまま (期待側だけ prefix にすると生成側の Int 符号と一致しない)`
tokens == [0]
names == [0]
defs == [[0]]
finalSig == [0]
defPats == [0 0]
`open (入力席): src が無い間 bytes は !_ のはずだが、比較リテラルでは !_ を主張できない。ここでは在る側の期待を置いて open として残す`
bytes == [0 97 115 109 1 0 0 0]
bytesNF == [0 97 115 109 1 0 0 0]
`pattern 席: 空の段1組からは WASM magic + version だけ`
bytesGo [[[0] [0] [0]] [0] 0] == [0 97 115 109 1 0 0 0]
bytesNFGo [[[0] [0] [0]] [0] 0] == [0 97 115 109 1 0 0 0]
`空白2並置: pattern 席の bytesGo でも試す`
bytesGo  [[[0] [0] [0]] [0] 0] == [0 97 115 109 1 0 0 0]
`open (インタプリタ限界/期待未確定): stage1Go は空の字句結果でも TS 読みで <function> を含む列になる。期待値は未確定のため番兵を置く`
stage1Go [[0] [0] 0] == [0]
