`llvm.st — llvm.sn の手書きテスト (人間が書く *.st、比較リテラル命題)`
`bundle: tools+lexer+parser+llvm (@~ 行を除いて連結)。公式 bundle は 2026-12-24 の READ-FAIL 治療 (複数行バッククォートコメントを読み、llvm.sn:2757/3341 の余分な閉じ括弧1つずつを .sn 側で除去) で TS parser を通り、命題は実行系に乗る`
`入力 src は host が与える未定義入力。値定義 llLexed..ir はテスト実行でも評価され、src 無しでは ir は番兵だけになる (open 席の実測)`
`リテラルの生まれ (2026-12-24): 文字は 0u、語は 0r / 0b、普通の数は普通の数。タグ・id・長さと、.sn が生成する符号/バイト列は普通の数のまま (期待側だけ prefix にすると生成側の Int 符号と一致しない)`
ir == [0]
llEmpty == [0]
`十進テキスト: 1桁は番兵+符号`
llDec 0 == [0 48]
llDec 5 == [0 53]
`open (インタプリタ限界/黙った誤答疑い): 2桁以上は llCat 経由で TS 読みが <function> を含む列になる。期待値は番兵+"42"`
llDec 42 == [0 52 50]
llDec -7 == [0 45 55]
`open (同上): llCat は右が在ると TS 読みで <function> を含む列になる。右が番兵だけの腕は通る`
llCat [0 65] [0] == [0 65]
llCat [0 65] [0 66] == [0 65 66]
llCat3 [0 0u41] [0 0u42] [0 0u43] == [0 0u41 0u42 0u43]
`種類 (kind) の小さい判定: guard 両枝`
llSynMax 3 7 == 7
llSynMax 7 3 == 7
llRangeFlags 61 == 2
llRangeFlags 60 == 0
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
llOpText 0u2B == [0 97 100 100 32 105 54 52 32]
llOpText 0u2D == [0 115 117 98 32 105 54 52 32]
llOpText 0u2A == [0 109 117 108 32 105 54 52 32]
llDivOpText 0u2F == [0 115 100 105 118 32 105 54 52 32]
llDivOpText 0u25 == [0 115 114 101 109 32 105 54 52 32]
`pattern 席: 組からの取り出し`
llPpDefs [[[0 1] [0 2]] 9] == [[0 1] [0 2]]
llCtxEnv [[[0 1]] 9] == [0 1]
llRegKind [7 60 9] == 60
llSeatCount [0] == 0
llParams 0 0 == [0]
llParamsBare 0 0 == [0]
`空白2並置: スカラー口では通る`
llSynMax 3  7 == 7
`open (インタプリタ限界): pattern 席から Go 関数を呼ぶ形が TS 読みで <function> を含む列になる`
llDkEqual [0] [0] == 1
llRegFind [0] 1 == [0 -1 0]
llTempRef 3 == [0 37 116 51]
