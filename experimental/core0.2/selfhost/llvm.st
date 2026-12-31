`llvm.st — llvm.sn の手書きテスト (人間が書く *.st、比較リテラル命題)`
`bundle: tools+lexer+parser+llvm (@~ 行を除いて連結)。公式 bundle は 2026-12-24 の READ-FAIL 治療 (複数行バッククォートコメントを読み、llvm.sn:2757/3341 の余分な閉じ括弧1つずつを .sn 側で除去) で TS parser を通り、命題は実行系に乗る`
`入力 src は host が与える未定義入力。値定義 llLexed..ir はテスト実行でも評価され、src 無しでは ir は空テキスト側に落ちる (open 席の実測)`
`リテラルの生まれ (2026-12-24): 文字は 0u、語は 0r / 0b、普通の数は普通の数。タグ・id・長さと、.sn が生成する符号/バイト列は普通の数のまま (期待側だけ prefix にすると生成側の Int 符号と一致しない)`
ir == [0]
llEmpty == [0]
`十進テキスト: 番兵なし符号列 (1桁はスカラー)`
llDec 0 == 48
llDec 5 == 53
`2桁以上は隣接連結の符号列`
llDec 42 == [52 50]
llDec -7 == [45 55]
`llCat 本体は隣接連結そのもの。空テキストは空器 llTxtEmpty`
llCat [65 66] llTxtEmpty == [65 66]
llCat [65] [66 67] == [65 66 67]
llCat3 [0u41] [0u42] [0u43] == [0u41 0u42 0u43]
`種類 (kind) の小さい判定: guard 両枝`
llSynMax 3 7 == 7
llSynMax 7 3 == 7
`旗: Char=2、書かれた終端席 (op 126) =4 (range-end-void)`
llRangeFlags [19 1] 61 == 2
llRangeFlags [19 1] 60 == 0
llRangeFlags [19 126] 61 == 6
llRangeFlags [19 126] 60 == 4
llElemKind [13 1] == 1
llElemKind [12 1] == 0
llSeatKind [14 1] == 1
llSeatKind [13 1] == 0
llKindFieldKind 0 == 0
llKindFieldKind 60 == 60
llKindFieldKind 5 == -1
llRangeKindOf 60 == 61
llRangeKindOf 0 == 1
llGetKind 50 == 0
llGetKind 61 == 60
llGetKind 3 == 2
llSynGet 50 == 0
llSynGet 61 == 60
llSynGet 3 == 2
llSynGet 0 == 0
llKindSliceGo 50 == 50
llKindSliceGo 61 == 61
llKindSliceGo 3 == 3
llKindSliceGo 0 == -1
llKindGetGo 3 == 2
llKindGetGo 0 == -1
llKindJoin -2 60 == 60
llKindJoin 60 60 == 60
llKindJoin 60 0 == -1
llKindLogicJoin 60 60 == 60
llKindLogicJoin 60 0 == -1
llRowsEndKind 60 == 60
llRowsEndKind -1 == 0
llElemsOkEnd [0] == 1
llElemsOkEnd [0 1] == 0
llSeen [0 1 2] 2 == 1
llSeen [0 1 2] 5 == 0
`テキスト断片の選択 (値定義 llTxt* を返す)`
llOpText 0u2B == [97 100 100 32 105 54 52 32]
llOpText 0u2D == [115 117 98 32 105 54 52 32]
llOpText 0u2A == [109 117 108 32 105 54 52 32]
llDivOpText 0u2F == [115 100 105 118 32 105 54 52 32]
llDivOpText 0u25 == [115 114 101 109 32 105 54 52 32]
`pattern 席: 組からの取り出し`
llPpDefs [[[0 1] [0 2]] 9] == [[0 1] [0 2]]
llCtxEnv [[[0 1]] 9] == [0 1]
llRegKind [7 60 9] == 60
llSeatCount [0] == 0
llCat (llParams 0 0) [65 66] == [65 66]
llCat (llParamsBare 0 0) [65 66] == [65 66]
`llBareHead: llCat9 groups8<arity9 で口未充填・先行グループ消失の黙った誤答を直した形。頭テキストが present に出る事を pin`
llBareHead [1] [0] [0] == [59 32 32 115 105 103 110 46 49 46 98 97 114 101 58 32 112 114 101 115 101 110 99 101 32 112 114 111 118 101 110 44 32 112 97 105 114 32 101 114 97 115 101 100 10 100 101 102 105 110 101 32 105 54 52 32 64 115 105 103 110 46 49 46 98 97 114 101 40 41 32 123 10 101 110 116 114 121 58 10]
`空白2並置: スカラー口では通る`
llSynMax 3  7 == 7
`open (インタプリタ限界): pattern 席から Go 関数を呼ぶ形が TS 読みで <function> を含む列になる`
llDkEqual [0] [0] == 1
llRegFind [0] 1 == [0 -1 0]
llTempRef 3 == [37 116 51]
`隣接連結の席: 裸の流れは器を溶かし、要素席・因子席は段を保つ`
llBareElemKind 1 0 == 0
llBareElemKind 2 0 == 1
llBareElemKind 61 0 == 60
llBareElemKind 62 0 == 61
llBareElemKind 0 0 == 0
llBareElemKind 60 0 == 60
llBareElemKind 50 0 == 50
llBareElemKind 1 1 == 1
llBareElemKind 61 1 == 61
llElemResultKind 0 == 1
llElemResultKind 60 == 61
llSynBareKind 1 0 == 1
llSynBareKind 0 0 == 1
llSynBareKind 60 0 == 61
llSynBareKind 61 0 == 61
llSynBareKind 1 1 == 2
llKindWrap 1 == 2
llKindWrap 0 == 1
llKindWrap -1 == -1
llKindGetGo 62 == 61
llKindGetGo 51 == 50
llKindSliceGo 62 == 62
llSynGet 62 == 61
llIsRangeTree [19, 126, 0, 0] == 1
llIsRangeTree [15, [19, 126, 0, 0]] == 1
llIsRangeTree [15, [16, 0]] == 0
llConstructKind 0 [15, 0] 1 == 1
llConstructKind 1 [15, 0] 1 == 2
llConstructKind 2 [15, 0] 1 == 2
len llTxtRtConcat == 914
`種類の席: 裸の二つの器は平らな器、器の中の二つの器と積の二因子は入れ子`
llKindRow [16, snoc (snoc 0 [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]) [15, [16, snoc (snoc 0 [1, 3]) [1, 4]]]] [0] == 1
llKindBracket [15, [16, snoc (snoc 0 [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]) [15, [16, snoc (snoc 0 [1, 3]) [1, 4]]]]] [0] == 2
llKindBracket [15, [17, snoc (snoc 0 [16, snoc (snoc 0 [1, 1]) [1, 2]]) [16, snoc (snoc 0 [1, 3]) [1, 4]]]] [0] == 2
llKindBracket [15, [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]] [0] == 2
llSynBare (snoc (snoc 0 [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]) [15, [16, snoc (snoc 0 [1, 3]) [1, 4]]]) [0] [0] == 1
llSynProduct (snoc (snoc 0 [16, snoc (snoc 0 [1, 1]) [1, 2]]) [16, snoc (snoc 0 [1, 3]) [1, 4]]) [0] [0] == 2
`生成の席: 結果の組の種類 (位置6) と次の一時番号 (位置3)`
(llExprRow (snoc (snoc 0 [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]) [15, [16, snoc (snoc 0 [1, 3]) [1, 4]]]) [0] 0 0 0) ' 6 == 1
(llExprRow (snoc (snoc 0 [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]) [15, [16, snoc (snoc 0 [1, 3]) [1, 4]]]) [0] 0 0 0) ' 3 == 16
(llExprConstruct (snoc (snoc 0 [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]) [15, [16, snoc (snoc 0 [1, 3]) [1, 4]]]) [0] 0 0 0) ' 6 == 2
(llExprProduct (snoc (snoc 0 [16, snoc (snoc 0 [1, 1]) [1, 2]]) [16, snoc (snoc 0 [1, 3]) [1, 4]]) [0] 0 0 0) ' 6 == 2
(llExprRow (snoc (snoc 0 [1, 0]) [15, [16, snoc (snoc 0 [1, 3]) [1, 4]]]) [0] 0 0 0) ' 6 == 1
(llExprRow (snoc (snoc 0 [15, [16, snoc (snoc 0 [21, 97]) [21, 98]]]) [21, 99]) [0] 0 0 0) ' 6 == 61
(llExprConstruct (snoc (snoc 0 [15, [16, snoc (snoc 0 [21, 97]) [21, 98]]]) [15, [16, snoc (snoc 0 [21, 99]) [21, 100]]]) [0] 0 0 0) ' 6 == 62
(llExprBracket [15, [15, [16, snoc (snoc 0 [1, 1]) [1, 2]]]] [0] 0 0 0) ' 6 == 2
