`phaseio.st — phaseio.sn の手書きテスト (2026-12-24)`
`命題は比較リテラル直接。落ちる命題は消さず開いた命題として残す`
`同名 phaseio.sn と同じ評価器で評価するテスト。型情報収集のproxyでもある`
`リテラルの生まれ (2026-12-24): 文字は 0u、語は 0r / 0b、普通の数は普通の数。タグ・id・長さと、.sn が生成する符号/バイト列は普通の数のまま (期待側だけ prefix にすると生成側の Int 符号と一致しない)`
`chunk 化入力を読む mgAtW / mgParse / mgSection 系は、インタプリタで止まる (timeout 実測) ので実行行に入れず、末尾にコメントで残す`

`道具: 列と cons と記録`
mgPush [1 2] 3 == [1 2 3]
mgCat [1] [2 3] == [1 2 3]
mgRecord2 [1] [2] == [1, [[2], 0]]
mgRecAt [[1], [[2], 0]] 1 == [2]
mgRecord2S 1 2 == [1, [2, 0]]
mgRecord3 [1] [2] [3] == [1, [[2], [[3], 0]]]
mgRecord4 1 [2] [3] [4] == [1, [[2], [[3], [[4], 0]]]]
mgLenSmall [1 2 3] == 3
mgLenSmall [] == 0
mgHeadW [9, [8, 0]] == 9
mgTailC [9, [8, 0]] == [8, 0]
mgLen [1 2 3] == 3
mgCountC [[1], [[2], 0]] == 2
mgNth [10, [20, [30, 0]]] 1 == 20
mgNth [10, [20, [30, 0]]] 0 == 10
mgRev [[1], [[2], 0]] == [[2], [[1], 0]]
mgEqSeq [1 2] [1 2] == 1
mgEqSeq [1 2] [1 3] == 0
mgDrop [1 2 3] 1 == [2 3]
mgDrop [1 2 3] 0 == [1 2 3]
mgJoinSegs [[1 2], [[3], 0]] == [1 2 3]
mgDropC [[1], [[2], 0]] 1 == [[2], 0]
mgTake [1 2 3] 2 == [1 2]
mgSeg [1 2 3] 1 2 == [2 3]
mgAt [10 20 30] 1 == 20
mgAt [10 20 30] 0 == 10
mgLenW [3, [[[1 2 3]], 0]] == 3
mgMin 3 7 == 3
mgMin 7 3 == 3
mgTakeC [[1], [[2], 0]] 1 == [[1], 0]
mgChunkW [1 2 3] == [3, [[[[1 2 3], 0], 0], 0]]

`断片の長さ: 知らない形は -8`
mgConsLen 9 [2 0 97 98] 0 == 4
mgConsLen 9 [-1 0] 0 == -8
mgConsSegLen 9 [2 0 0u61 0u62] 0 == 4
mgTreeLen [1 5] 0 == 2
mgTreeLen [3 43 1 5 1 6] 0 == 6
mgTreeLen [99 0] 0 == -8
mgSeatLen [2 10] 0 == 2
mgSeatLen [14 1 0 2 10] 0 == 5
mgItemLen 9 [97] 0 == 1
mgItemLen 8 [1 1] 0 == 2
mgItemLen 5 [1 5] 0 == 2
mgItemLen 99 [1 5] 0 == -8

`名前表と id 検査・収集`
mgEqName [1 0 0u61] [1 1 0u61] == 1
mgEqName [1 0 0u61] [1 0 0u62] == 0
mgFindName [[1 0 0u61], [[1 0 0u62], 0]] [1 0 0u62] 1 == 2
mgFindName [[1 0 0u61], 0] [1 0 0u62] 1 == -1
mgGlobalTab [] 0 == 0
mgValidTree [2 10] 0 == 2
mgValidTree [2 -1] 0 == -1
mgValidId 5 == 1
mgValidId -1 == 0
mgValidSeat [2 10] 0 == 2
mgValidDef [[1 0 1 5], [[0], [[2 1 0], 0]]] == 1
mgValidDefs [] == 1
mgValidDefs [[[1 0 1 5], [[0], [[2 1 0], 0]]], 0] == 1
mgCollectId 0 10 5 == [10, 0]
mgCollectId 0 3 5 == 0
mgMemI [3, [5, 0]] 5 == 1
mgMemI [3, [5, 0]] 4 == 0
mgCollectTree [2 10] 0 0 5 == [[10, 0], [2, 0]]
mgCollectSeat [2 10] 0 0 5 == [[10, 0], [2, 0]]
mgCollectDefs [] 0 5 == 0
mgSynAssoc [10, [11, 0]] 100 == [[10, [101, 0]], [[11, [100, 0]], 0]]
mgAssocFind [[10, [100, 0]], 0] 10 == 100
mgAssocFind [[10, [100, 0]], 0] 11 == -1

`id の張り替えと重複の一致`
mgRemapId 0 [[0], [0, [0, 0]]] == 0
mgRemapSig [2 0 1] [[0], [0, [0, 0]]] == [4 0 1 -1 0 1]
mgRemapPat [0] [[0], [0, [0, 0]]] == [0]
mgRemapPat [1 1 0 2 0] [[0], [0, [0, 0]]] == [1 1 0 2 0]
mgRemapTree [1 5] 0 [[0], [0, [0, 0]]] == [[1 5], [2, 0]]
mgRemapDef [0 0 1 5] [[0], [0, [0, 0]]] == [0 0 1 5]
mgEqWord 5 5 == 1
mgEqWord 5 6 == 0
mgEqId 5 5 10 0 == [1, [0, 0]]
mgEqId 15 16 10 0 == [1, [[[15, [16, 0]], 0], 0]]
mgEqTree [1 5] 0 [1 5] 0 10 0 == [1, [0, [2, [2, 0]]]]
mgEqSeat [2 10] 0 [2 10] 0 10 0 == [1, [0, [2, [2, 0]]]]
mgEqDefPat [1 0 1 5] [0] [1 0 1 5] [0] 10 == 1

`統合と符号化`
mgFindMerged [[1, [[1], [[0], [[2], 0]]]], 0] 1 == [1, [[1], [[0], [[2], 0]]]]
mgSigConflict [4 1 1 -1 0 1] [4 1 1 -1 0 1] == 0
mgSigConflict [4 1 2 -1 0 1] [4 1 1 -1 0 1] == -5
mgAssertKey [2 1 1] == [-1]
mgAssertKey [4 1 1 -1 0 1] == [0 1]
mgFoldDefs 0 [0] 0 0 10 == [0, [0, [0, 0]]]
mgFoldInputs [] [0] 0 [] 0 1 == [0, [0, [0, 0]]]
mgStubAt [0 1] 1 == 1
mgStubAt [0 1] 0 == 0
mgEncode [] [] == [1 0 0 0 0 0 0 0 0]
mgNameSeg [1 0 97] == [1 0 97]
mgNameSeg [0 0] == [0 0]
mgParseAll [] 0 == [1, [0, 0]]
mergeWords 0 [0] == [1 0 0 0 0 0 0 0 0]
mgSecNext [1, [[[1]], [5, [2, 0]]]] == 5
mgSecCount [1, [[[1]], [5, [2, 0]]]] == 2
mgItems 9 [2, [[[0u61 0u62]], 0]] 0 0 0 == [1, [0, [0, 0]]]

`空白2命題並置`
mgMin 3 7 = 3  mgEqWord 5 5 = 1

`止まる命題 (timeout 実測、実行行に入れない): mgAtW [3, [[[10 20 30]], 0]] 1 == 20`
`止まる命題: mgParse [9, [[[1 0 1 1 5]], 0]] == [-1, [0, [0, 0]]]`
`止まる命題: mgRemapSig [2 1 1] [[0], [0, [0, 0]]] == [4 1 1 -1 0 1]`

`未到達 helper への直接命題 (W 系は mgAtW に届かない Tag / Go / Done だけ)`
mgRecAtInner [[2], 0] 0 == [2]
mgRevGo [[1], [[2], 0]] 0 == [[2], [[1], 0]]
mgEqSeqGo [1 2] [1 2] 0 2 == 1
mgJoinN [[1 2], [[3], 0]] 2 == [1 2 3]
mgTakeFromGo [1 2 3] 1 2 [0] == [0 2 3]
mgChunkAt [[[[10 20 30]], 0]] 0 == [10 20 30]
mgConsLenHead 9 [2 0 0u61 0u62] 0 2 == 4
mgConsLenGo 9 [2 0 0u61 0u62] 2 2 == 4
mgConsLenStep 9 [2 0 0u61 0u62] 2 2 1 == 4
mgConsSegLenGo 0 4 == 4
mgConsSegLenGo 0 -8 == -8
mgTreeLenTag [1 5] 0 1 == 2
mgTreeLen2 [3 43 1 5 1 6] 0 == 6
mgTreeLen2Done 2 2 == 6
mgTreeLenPair [8 1 5 1 6] 0 == 5
mgTreeLenPairDone 2 2 == 5
mgTreeLenCall [4 1 1 0 1 5] 0 == 6
mgTreeLenGet [5 2 10 0] 0 == 4
mgTreeLenCons [16 1 0 1 5] 0 == 5
mgTreeLenWrap [15 1 5] 0 == 3
mgTreeLenSlice [18 2 10 1 0 1 5] 0 == 7
mgSeatLenTag [2 10] 0 2 == 2
mgSeatLenBracket [14 1 0 2 10] 0 == 5
mgSeatLenDefault [28 10 1 5] 0 == 4
mgDefLen [1 1 10 1 5] 0 == 5
mgPatLen [0] 0 == 1
mgPatLen [1 1 0 2 10] 0 == 5
mgSigLen [2 1 1] 0 == 3
mgSigLen [6 1 1 0 0 0 0] 0 == 7
mgAssertLen [0 1 0 1 1] 0 == 5
mgTreeLenTagW [1 5] 0 1 == 2
mgSeatLenTagW [2 10] 0 2 == 2
mgConsSegLenGoW 0 4 == 4
mgSecItems [1, [[[1]], [5, [2, 0]]]] == [[1]]
mgEqNameGo [1 0 0u61] [1 0 0u61] 0 1 == 1
mgFindNameStep [[1 0 0u61], 0] [1 0 0u61] 1 == 1
mgGlobalTabNames [[1 0 0u61], 0] 0 == [[1 0 0u61], 0]
mgGlobalTabAdd 0 [1 0 0u61] == [[1 0 0u61], 0]
mgValidTreeTag [2 10] 0 2 == 2
mgValidIdNext 10 2 == 2
mgValidIdNext -1 2 == -1
mgValidCall [4 1 1 0 1 5] 0 == 6
mgValidPair [1 5 1 6] 0 == 4
mgValidGet [5 2 10 0] 0 == 4
mgValidConsTree [1 0 1 5] 0 == 4
mgValidSeatTag [2 10] 0 2 == 2
mgValidPat [0] == 1
mgValidParams [1 1 10] 2 1 == 1
mgCollectIdAdd 0 10 == [10, 0]
mgMemIStep [5, [3, 0]] 5 == 1
mgCollectTreeTag [2 10] 0 0 5 2 == [[10, 0], [2, 0]]
mgSynAssocGo [11, [10, 0]] 100 0 == [[10, [101, 0]], [[11, [100, 0]], 0]]
mgAssocFindStep [[10, [100, 0]], 0] 10 == 100
mgChunkGo [1 2 3] 0 3 0 == [[1 2 3], 0]
mgGroupChunksGo [[1 2 3], 0] 0 == [[[1 2 3], 0], 0]
mgIdMapGo [[1 0 0u61], 0] [[1 0 0u61], 0] 0 == [[1], 0]
mgRemapTreeTag [1 5] 0 [[0], [0, [0, 0]]] 1 == [[1 5], [2, 0]]
mgEqNext [1, [0, 0]] 2 2 == [1, [0, [2, [2, 0]]]]
mgEqIdSyn 15 16 0 == [1, [[[15, [16, 0]], 0], 0]]
mgEqParams [1 1 10] [1 1 10] 10 0 == [1, [0, 0]]
mgEqPat [0] [0] 10 0 == [1, [0, 0]]
mgFindMergedStep [[1, [[1], [[0], [[2], 0]]]], 0] 1 == [1, [[1], [[0], [[2], 0]]]]
mgSigConflict2 [4 1 1 -1 0 1] [4 1 1 -1 0 1] == 0
mgSigConflict3 [4 1 1 -1 0 1] [4 1 1 -1 0 1] == 0
mgEncodeDefs [] 0 == 0
mgEncodePats [] 0 == [[0, 0], 0]
mgCatEntries [[1, [[1], [[0], [[2], 0]]]], 0] 1 0 == [[1], 0]
mgEncodeTab [] 0 == [[0, 0], 0]
mgCatNames [[1 0 0u61], 0] 0 == [[1 0 0u61], 0]
mgMergeDone [] [0, [0, [0, 0]]] == [1 0 0 0 0 0 0 0 0]
