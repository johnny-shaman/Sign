`codegen.st — codegen.sn の手書きテスト (人間が書く *.st、比較リテラル命題)`
`bundle: tools+lexer+parser+codegen (@~ 行を除いて連結)。公式 bundle は 2026-12-24 の READ-FAIL 治療 (slice 後カンマ ' 1~, を後置 slice として読む) で TS parser を通り、命題は実行系に乗る`
`バイト断片の符号化: 小さい i は積 [opcode, i]、中くらいは LEB の2バイト目まで`
`リテラルの生まれ (2026-12-24): 文字は 0u、語は 0r / 0b、普通の数は普通の数。タグ・id・長さと、.sn が生成する符号/バイト列は普通の数のまま (期待側だけ prefix にすると生成側の Int 符号と一致しない)`
byte 5 == [5]
lg 5 == [32 5]
lg 200 == [32 200 1]
ls 5 == [33 5]
callB 5 == [16 5]
callB 200 == [16 200 1]
retCallB 5 == [18 5]
loadB 5 == [41 0 5]
ic32 5 == [65 5]
ic32 -5 == [65 123]
ic32 100 == [65 228 0]
ic32 -100 == [65 156 127]
ic 5 == [66 5]
ic -5 == [66 123]
`open (インタプリタ限界/黙った誤答疑い): 大きい i の腕 cat [32] (uleb i) が TS 読みで <function> を含む列になる。期待値は LEB128 の手計算`
lg 20000 == [32 160 156 1]
`畳み込みの比較: guard 両枝`
foldEq 3 3 == 1
foldEq 3 4 == 0
foldNe 3 4 == 1
foldNe 3 3 == 0
foldLt 3 4 == 1
foldLt 4 3 == 0
foldGt 4 3 == 1
foldGt 3 4 == 0
foldLe 4 4 == 1
foldLe 5 4 == 0
foldGe 4 4 == 1
foldGe 3 4 == 0
foldIsChar 1 == 1
foldIsChar 2 == 0
foldKindOf 2 0 == 2
foldKindOf 0 2 == 2
foldKindOf 0 0 == 0
hlCallShapeSafe 1 == 4
hlCallShapeSafe 0 == 0
`ローカル番地の配置 (sb + offset)`
blkVL 10 2 == 16
blkPL 10 2 == 17
blkDL 10 2 == 18
projVL 10 2 == 62
projPL 10 2 == 63
avL 10 2 == 86
apL 10 2 == 87
rwPow2 0 == 1
rwPow2 5 == 32
`pattern 席: 断片を溶かして繋ぐ catNF`
cat3F [1] [2] [3] == [1 2 3]
cat4F [1] [2] [3] [4] == [1 2 3 4]
cat9F [1] [2] [3] [4] [5] [6] [7] [8] [9] == [1 2 3 4 5 6 7 8 9]
moreQ [[0 1] [0 2]] == 1
moreQ [[0 1] [0]] == 0
roWholeEl [13 7] == 7
roWholeEl [12 7] == -1
`空白2並置: スカラー口では通る`
foldEq 3  3 == 1
`open (空白2): pattern 席の cat3F は空白2だと TS 読みで <function> を含む列になる`
cat3F [1]  [2]  [3] == [1 2 3]
`open (インタプリタ限界): catL は積の断片列を繋ぐはずだが TS 読みで !_ (convAllF 経由)。stA も同じ`
catL [[33, 57], [33, 86]] == [33 57 33 86]
stA 0 0 == [33 57 33 86]
`#export: 空の定義列は WASM magic + version だけ`
genModule2 [0] [0] [0] [0] == [0 97 115 109 1 0 0 0]
genModule2NF [0] [0] [0] [0] == [0 97 115 109 1 0 0 0]
`open (#export): 空入力の inputsListPats / inputs2Go は TS 読みで !_ (countC 経由)。期待値は空の入力列の想定で未確定`
inputsListPats [0] [0] [0] [0] == [0]
inputs2Go [[[0] [0] [0]] [0] 0] == [0]
`隣接連結 (2026-12-25): 裸の構築の項目 mode。sb=0 depth=0 では av=56 ap=57 cnt=60 src=61。括りの項目は例外なく列ならほぐれる (isSeq の枝: cnt=len src=2、列でなければ cnt=1 src=1)`
genConsModeIn 0 [0] 0 0 [15, [16, [[1, 1], 0]]] == [32 56 16 1 4 64 32 56 41 0 0 33 60 66 2 33 61 5 66 1 33 60 66 1 33 61 11]
`名前・呼び出し結果の項目も同じ isSeq の枝 (文字列の値も文字の列としてここでほぐれる)`
genConsModeIn 0 [0] 0 0 [2, 7] == [32 56 16 1 4 64 32 56 41 0 0 33 60 66 2 33 61 5 66 1 33 60 66 1 33 61 11]
genConsModeIn 0 [0] 0 0 [4, 7, [[1, 1], 0]] == [32 56 16 1 4 64 32 56 41 0 0 33 60 66 2 33 61 5 66 1 33 60 66 1 33 61 11]
`スカラーの葉はほぐさない: 数・文字・語は cnt=1 src=1 (文字の符号位置が番地に見えても)`
genConsModeIn 0 [0] 0 0 [1, 5] == [66 1 33 60 66 1 33 61]
genConsModeIn 0 [0] 0 0 [21, 97] == [66 1 33 60 66 1 33 61]
genConsModeIn 0 [0] 0 0 [20, 1, 0] == [66 1 33 60 66 1 33 61]
`スライス項目は列の長さぶんほぐれる (src=2)`
genConsModeIn 0 [0] 0 0 [6, [2, 7], 0] == [32 56 41 0 0 33 60 66 2 33 61]
`spread 項 [13 中身] の mode は中身の裸の mode: 器ならほぐれ、文字の葉ならスカラーのまま`
genConsModeIn 0 [0] 0 0 [13, [15, [16, [[1, 1], 0]]]] == [32 56 16 1 4 64 32 56 41 0 0 33 60 66 2 33 61 5 66 1 33 60 66 1 33 61 11]
genConsModeIn 0 [0] 0 0 [13, [21, 97]] == [66 1 33 60 66 1 33 61]
`要素席 (括りの中) は保持: 在れば cnt=1 src=1 のまま (spread 項だけが genConsMode へ回る)`
genConsModeNS 0 0 == [66 0 33 60 66 0 33 61 32 57 4 64 66 1 33 60 66 1 33 61 11]
`apply surplus: 座数ぶんの呼び出しと余剰の cons に割る (構築の項目列になる形)`
takeArgs [[1, 1], [[1, 2], [[1, 3], 0]]] 1 == [[1, 1], 0]
dropArgs [[1, 1], [[1, 2], [[1, 3], 0]]] 1 == [[1, 2], [[1, 3], 0]]
genSurplusItems 4 7 [[1, 1], [[15, [16, [[1, 3], 0]]], 0]] 1 == [[4, 7, [[1, 1], 0]], [[15, [16, [[1, 3], 0]]], 0]]
