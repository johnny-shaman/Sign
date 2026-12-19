mgPush                : [A ~A] -> A -> [[A ~A] A]
mgRecord2             : [A ~A] -> [A ~A] -> [[A ~A] [[A ~A] Int]]
mgRecAt               : [A ~A] -> A -> ?
mgRecAtInner          : [A ~A] -> A -> [? A]
mgRecord2S            : A -> A -> [A [A Int]]
mgRecord3             : [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [[A ~A] [[A ~A] Int]]]
mgRecord4             : A -> [A ~A] -> [A ~A] -> [A ~A] -> [A [[A ~A] [[A ~A] [[A ~A] Int]]]]
mgLenSmall            : [A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A ~A] -> A
mgCat                 : [A ~A] -> [A ~A] -> [[A ~A] [A ~A]]
mgHeadW               : [A ~A] -> A
mgTailC               : [A ~A] -> ?
mgLen                 : [A ~A] -> A
mgCountC              : [A ~A] -> A
mgNth                 : [A ~A] -> A -> ?
mgRev                 : [A ~A] -> [? Int]
mgRevGo               : [A ~A] -> [A ~A] -> ?
mgEqSeq               : [A ~A] -> [A ~A] -> ?
mgEqSeqGo             : [A ~A] -> [A ~A] -> A -> A -> ?
mgDrop                : [A ~A] -> A -> ?
mgJoinSegs            : [A ~A] -> [? A]
mgJoinN               : [A ~A] -> A -> ?
mgDropC               : [A ~A] -> A -> ?
mgTake                : [A ~A] -> A -> [? Int A]
mgTakeFrom            : [A ~A] -> A -> A -> ?
mgTakeFromGo          : [A ~A] -> A -> A -> [A ~A] -> ?
mgSeg                 : [A ~A] -> A -> A -> ?
mgAt                  : [A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A ~A] -> A -> ?
mgLenW                : [A ~A] -> ?
mgChunkAt             : [A ~A] -> A -> ?
mgAtW                 : [A ~A] -> A -> ?
mgSegW                : [A ~A] -> A -> A -> [? A A]
mgSegWGo              : [A ~A] -> A -> A -> [? A A ? A]
mgSegWStep            : [A ~A] -> A -> A -> [A ~A] -> A -> ?
mgConsLen             : A -> [A ~A] -> A -> [? [A ~A] A ?]
mgConsLenHead         : A -> [A ~A] -> A -> A -> ?
mgConsLenGo           : A -> [A ~A] -> A -> A -> A
mgConsLenStep         : A -> [A ~A] -> A -> A -> A -> A
mgConsSegLen          : A -> [A ~A] -> A -> [(A -> A) [? [A ~A] A ?]]
mgConsSegLenGo        : A -> A -> A
mgTreeLen             : [A ~A] -> A -> [? A ?]
mgTreeLenTag          : [A ~A] -> A -> A -> ?
mgTreeLen2            : [A ~A] -> A -> [(A -> A -> A) A [? A ?]]
mgTreeLen2Go          : [A ~A] -> A -> A -> A
mgTreeLen2Done        : A -> A -> A
mgTreeLenPair         : [A ~A] -> A -> [(A -> A -> A) A [? A ?]]
mgTreeLenPairGo       : [A ~A] -> A -> A -> A
mgTreeLenPairDone     : A -> A -> A
mgTreeLenCall         : [A ~A] -> A -> ?
mgTreeLenCallGo       : A -> A
mgTreeLenGet          : [A ~A] -> A -> ?
mgTreeLenGetGo        : A -> A
mgTreeLenCons         : [A ~A] -> A -> ?
mgTreeLenConsGo       : A -> A
mgTreeLenWrap         : [A ~A] -> A -> ?
mgTreeLenWrapGo       : A -> A
mgTreeLenSlice        : [A ~A] -> A -> [(A -> A -> A) A [? A ?]]
mgTreeLenSliceGo      : [A ~A] -> A -> A -> A
mgTreeLenSliceGo2     : [A ~A] -> A -> A -> A -> A
mgTreeLenSliceDone    : A -> A -> A -> A
mgSeatLen             : [A ~A] -> A -> [? A ?]
mgSeatLenTag          : [A ~A] -> A -> A -> ?
mgSeatLenBy           : [A ~A] -> A -> ?
mgSeatLenByGo         : A -> A
mgSeatLenBracket      : [A ~A] -> A -> ?
mgSeatLenBracketGo    : A -> A
mgSeatLenDefault      : [A ~A] -> A -> ?
mgSeatLenDefaultGo    : A -> A
mgItemLen             : A -> [A ~A] -> A -> ?
mgDefLen              : [A ~A] -> A -> [? A ?]
mgDefLenGo            : [A ~A] -> A -> A -> ?
mgDefLenDone          : A -> A -> A
mgPatLen              : [A ~A] -> A -> [? A ?]
mgPatLenTag           : [A ~A] -> A -> A -> ?
mgPatLenSeats         : [A ~A] -> A -> ?
mgPatLenSeatsGo       : A -> A
mgSigLen              : [A ~A] -> A -> [? A ?]
mgSigLenTag           : [A ~A] -> A -> A -> ?
mgSigLenAssert        : [A ~A] -> A -> ?
mgSigLenAssertGo      : A -> A
mgAssertLen           : [A ~A] -> A -> ?
mgAssertLenGo         : A -> A
mgConsLenW            : A -> [A ~A] -> A -> [? [A ~A] A ?]
mgConsLenHeadW        : A -> [A ~A] -> A -> A -> ?
mgConsLenGoW          : A -> [A ~A] -> A -> A -> A
mgConsLenStepW        : A -> [A ~A] -> A -> A -> A -> A
mgConsSegLenW         : A -> [A ~A] -> A -> [(A -> A) [? [A ~A] A ?]]
mgConsSegLenGoW       : A -> A -> A
mgTreeLenW            : [A ~A] -> A -> [? A ?]
mgTreeLenTagW         : [A ~A] -> A -> A -> ?
mgTreeLen2W           : [A ~A] -> A -> [(A -> A -> A) A [? A ?]]
mgTreeLen2GoW         : [A ~A] -> A -> A -> A
mgTreeLen2DoneW       : A -> A -> A
mgTreeLenPairW        : [A ~A] -> A -> [(A -> A -> A) A [? A ?]]
mgTreeLenPairGoW      : [A ~A] -> A -> A -> A
mgTreeLenPairDoneW    : A -> A -> A
mgTreeLenCallW        : [A ~A] -> A -> ?
mgTreeLenCallGoW      : A -> A
mgTreeLenGetW         : [A ~A] -> A -> ?
mgTreeLenGetGoW       : A -> A
mgTreeLenConsW        : [A ~A] -> A -> ?
mgTreeLenConsGoW      : A -> A
mgTreeLenWrapW        : [A ~A] -> A -> ?
mgTreeLenWrapGoW      : A -> A
mgTreeLenSliceW       : [A ~A] -> A -> [(A -> A -> A) A [? A ?]]
mgTreeLenSliceGoW     : [A ~A] -> A -> A -> A
mgTreeLenSliceGo2W    : [A ~A] -> A -> A -> A -> A
mgTreeLenSliceDoneW   : A -> A -> A -> A
mgSeatLenW            : [A ~A] -> A -> [? A ?]
mgSeatLenTagW         : [A ~A] -> A -> A -> ?
mgSeatLenByW          : [A ~A] -> A -> ?
mgSeatLenByGoW        : A -> A
mgSeatLenBracketW     : [A ~A] -> A -> ?
mgSeatLenBracketGoW   : A -> A
mgSeatLenDefaultW     : [A ~A] -> A -> ?
mgSeatLenDefaultGoW   : A -> A
mgItemLenW            : A -> [A ~A] -> A -> ?
mgDefLenW             : [A ~A] -> A -> [? A ?]
mgDefLenGoW           : [A ~A] -> A -> A -> ?
mgDefLenDoneW         : A -> A -> A
mgPatLenW             : [A ~A] -> A -> [? A ?]
mgPatLenTagW          : [A ~A] -> A -> A -> ?
mgPatLenSeatsW        : [A ~A] -> A -> ?
mgPatLenSeatsGoW      : A -> A
mgSigLenW             : [A ~A] -> A -> [? A ?]
mgSigLenTagW          : [A ~A] -> A -> A -> ?
mgSigLenAssertW       : [A ~A] -> A -> ?
mgSigLenAssertGoW     : A -> A
mgAssertLenW          : [A ~A] -> A -> ?
mgAssertLenGoW        : A -> A
mgSection             : A -> [A ~A] -> A -> [? [A ~A] A ?]
mgSectionHead         : A -> [A ~A] -> A -> A -> ?
mgSectionGo           : A -> [A ~A] -> A -> A -> [? A A]
mgSectionDone         : [A ~A] -> A -> A -> ?
mgSecItems            : [A ~A] -> ?
mgSecNext             : [A ~A] -> ?
mgSecCount            : [A ~A] -> ?
mgItems               : A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgItemsStep           : A -> [A ~A] -> A -> A -> [A ~A] -> A -> ?
mgParse               : [A ~A] -> ?
mgParseDefs           : [A ~A] -> [? [? [A ~A] A ?]]
mgParsePats           : [A ~A] -> [A ~A] -> ?
mgParseSig            : [A ~A] -> [A ~A] -> [A ~A] -> ?
mgParseTab            : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgParseDone           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgParseParallel       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgParseParallel2      : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgParseZip            : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [Int [[? [? Int] [? Int] Int] [[? Int] Int]]]
mgZip                 : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgParseAll            : [A ~A] -> [A ~A] -> ?
mgParseAllStep        : [A ~A] -> [A ~A] -> [A ~A] -> ?
mgEqName              : [A ~A] -> [A ~A] -> ?
mgEqNameCodes         : [A ~A] -> [A ~A] -> [? [A ~A] Int A]
mgEqNameGo            : [A ~A] -> [A ~A] -> A -> A -> ?
mgFindName            : [A ~A] -> [A ~A] -> A -> ?
mgFindNameStep        : [A ~A] -> [A ~A] -> A -> ?
mgGlobalTab           : [A ~A] -> [A ~A] -> ?
mgGlobalTabNames      : [A ~A] -> [A ~A] -> ?
mgGlobalTabAdd        : [A ~A] -> [A ~A] -> ?
mgValidTree           : [A ~A] -> A -> [? A ?]
mgValidTreeTag        : [A ~A] -> A -> A -> ?
mgValidId             : A -> Int
mgValidIdNext         : A -> A -> A
mgValidCall           : [A ~A] -> A -> ?
mgValidPair           : [A ~A] -> A -> [? [? A ?]]
mgValidPairGo         : [A ~A] -> A -> ?
mgValidGet            : [A ~A] -> A -> ?
mgValidGetGo          : A -> A
mgValidSlice          : [A ~A] -> A -> [? [? A ?]]
mgValidSliceGo        : [A ~A] -> A -> ?
mgValidConsTree       : [A ~A] -> A -> [(A -> A -> A) A ?]
mgValidConsTreeGo     : [A ~A] -> A -> A -> A
mgValidConsTreeStep   : [A ~A] -> A -> A -> A
mgValidSeat           : [A ~A] -> A -> [(A -> A -> A) A ?]
mgValidSeatTag        : [A ~A] -> A -> A -> A
mgValidBy             : [A ~A] -> A -> A
mgValidDefault        : [A ~A] -> A -> ?
mgValidConsSeat       : [A ~A] -> A -> [(A -> A -> A) A ?]
mgValidConsSeatGo     : [A ~A] -> A -> A -> A
mgValidConsSeatStep   : [A ~A] -> A -> A -> A
mgValidPat            : [A ~A] -> ?
mgValidParams         : [A ~A] -> A -> A -> ?
mgValidDef            : [A ~A] -> Int
mgValidDef2           : [A ~A] -> Int
mgValidDef3           : [A ~A] -> Int
mgValidDef4           : [A ~A] -> Int
mgValidDefs           : [A ~A] -> ?
mgValidDefsStep       : [A ~A] -> ?
mgCollectId           : [A ~A] -> A -> A -> ?
mgCollectIdAdd        : [A ~A] -> A -> ?
mgMemI                : [A ~A] -> A -> ?
mgMemIStep            : [A ~A] -> A -> ?
mgCollectTree         : [A ~A] -> A -> [A ~A] -> A -> [? A [A ~A] A ?]
mgCollectTreeTag      : [A ~A] -> A -> [A ~A] -> A -> A -> ?
mgCollectCall         : [A ~A] -> A -> [A ~A] -> A -> [? A ? A]
mgCollectPair         : [A ~A] -> A -> [A ~A] -> A -> [? A [? A [A ~A] A ?]]
mgCollectPairGo       : [A ~A] -> A -> [A ~A] -> [? A [A ~A] A ?]
mgCollectGet          : [A ~A] -> A -> [A ~A] -> A -> ?
mgCollectGetGo        : [A ~A] -> [? [A Int]]
mgCollectSlice        : [A ~A] -> A -> [A ~A] -> A -> [? A [? A [A ~A] A ?]]
mgCollectSliceGo      : [A ~A] -> A -> [A ~A] -> [? A [? A [A ~A] A ?]]
mgCollectConsTree     : [A ~A] -> A -> [A ~A] -> A -> [? A ? [A ~A] A]
mgCollectConsTreeGo   : [A ~A] -> A -> A -> [A ~A] -> A -> ?
mgCollectConsTreeStep : [A ~A] -> A -> A -> [A ~A] -> ?
mgCollectSeat         : [A ~A] -> A -> [A ~A] -> A -> [? A [A ~A] A ?]
mgCollectSeatTag      : [A ~A] -> A -> [A ~A] -> A -> A -> ?
mgCollectBy           : [A ~A] -> A -> [A ~A] -> A -> [? [A Int]]
mgCollectDefault      : [A ~A] -> A -> [A ~A] -> A -> [? A [A ~A] A ?]
mgCollectConsSeat     : [A ~A] -> A -> [A ~A] -> A -> [? A ? [A ~A] A]
mgCollectConsSeatGo   : [A ~A] -> A -> A -> [A ~A] -> A -> ?
mgCollectConsSeatStep : [A ~A] -> A -> A -> [A ~A] -> ?
mgCollectPat          : [A ~A] -> [A ~A] -> A -> ?
mgCollectParams       : [A ~A] -> A -> A -> [A ~A] -> A -> ?
mgCollectDef          : [A ~A] -> [A ~A] -> A -> [? ? A]
mgCollectDef2         : [A ~A] -> [A ~A] -> A -> [? ? A]
mgCollectDef3         : [A ~A] -> [A ~A] -> A -> [? ? A]
mgCollectDef4         : [A ~A] -> [A ~A] -> A -> ?
mgCollectDefs         : [A ~A] -> [A ~A] -> A -> ?
mgSynAssoc            : [A ~A] -> A -> [? A Int]
mgSynAssocGo          : [A ~A] -> A -> [A ~A] -> ?
mgAssocFind           : [A ~A] -> A -> ?
mgAssocFindStep       : [A ~A] -> A -> ?
mgChunkW              : [A ~A] -> [A [? Int]]
mgChunkGo             : [A ~A] -> A -> A -> [A ~A] -> ?
mgGroupChunks         : ?
mgGroupChunksGo       : [A ~A] -> [A ~A] -> ?
mgTakeC               : [A ~A] -> A -> ?
mgMin                 : A -> A -> A
mgIdMap               : [A ~A] -> [A ~A] -> [A [? Int]]
mgIdMapGo             : [A ~A] -> [A ~A] -> [A ~A] -> ?
mgRemapId             : A -> [A ~A] -> ?
mgRemapTree           : [A ~A] -> A -> [A ~A] -> [? A [A ~A] ?]
mgRemapTreeTag        : [A ~A] -> A -> [A ~A] -> A -> ?
mgRemapWrap           : [A ~A] -> A -> [A ~A] -> A -> [? [? A [A ~A] ?]]
mgRemapWrapGo         : A -> [A ~A] -> [[[A ~A] [A ~A]] [? Int]]
mgRemapWrapCons       : [A ~A] -> A -> [A ~A] -> A -> ?
mgRemapCall           : [A ~A] -> A -> [A ~A] -> [? A [A ~A] [? A [A ~A]]]
mgRemapCallGo         : [A ~A] -> A -> [A ~A] -> [A ~A] -> [[[A ~A] [A ~A]] [? Int]]
mgRemapTree2          : [A ~A] -> A -> [A ~A] -> [? A [A ~A] [? A [A ~A] ?]]
mgRemapTree2Go        : [A ~A] -> A -> [A ~A] -> [A ~A] -> [? A ? [? A [A ~A] ?]]
mgRemapTree2Done      : [A ~A] -> A -> [A ~A] -> [A ~A] -> [[[A ~A] [A ~A]] [? Int]]
mgRemapTreePair       : [A ~A] -> A -> [A ~A] -> A -> [? [A ~A] A [? A [A ~A] ?]]
mgRemapTreePairGo     : [A ~A] -> [A ~A] -> A -> [A ~A] -> [? ? [? A [A ~A] ?]]
mgRemapTreePairDone   : A -> [A ~A] -> [A ~A] -> [[[A ~A] [A ~A]] [? Int]]
mgRemapTreeGet        : [A ~A] -> A -> [A ~A] -> A -> [(A -> [A ~A] -> [[[A ~A] A] [A Int]]) A [? A [A ~A] ?]]
mgRemapTreeGetGo      : [A ~A] -> A -> [A ~A] -> [[[A ~A] A] [A Int]]
mgRemapTreeSlice      : [A ~A] -> A -> [A ~A] -> [? [A ~A] [? A [A ~A] ?]]
mgRemapTreeSliceGo    : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] ? [? A [A ~A] ?]]
mgRemapTreeSliceGo2   : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? ? [? A [A ~A] ?]]
mgRemapTreeSliceDone  : [A ~A] -> [A ~A] -> [A ~A] -> [? [? Int]]
mgRemapConsTree       : [A ~A] -> A -> [A ~A] -> [? A ? [A ~A] [? ?]]
mgRemapConsTreeGo     : [A ~A] -> A -> A -> [A ~A] -> [A ~A] -> ?
mgRemapConsTreeStep   : [A ~A] -> A -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgRemapSeat           : [A ~A] -> A -> [A ~A] -> [? A [A ~A] ?]
mgRemapSeatTag        : [A ~A] -> A -> [A ~A] -> A -> ?
mgRemapSeatDefault    : [A ~A] -> A -> [A ~A] -> [? A [A ~A] [? A [A ~A] ?]]
mgRemapSeatDefaultGo  : [A ~A] -> A -> [A ~A] -> [A ~A] -> [[[A ~A] [A ~A]] [? Int]]
mgRemapSeatBy         : [A ~A] -> A -> [A ~A] -> [[[A ~A] [A ~A]] [A Int]]
mgRemapConsSeat       : [A ~A] -> A -> [A ~A] -> [? A ? [A ~A] [? ?]]
mgRemapConsSeatGo     : [A ~A] -> A -> A -> [A ~A] -> [A ~A] -> ?
mgRemapConsSeatStep   : [A ~A] -> A -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgRemapPat            : [A ~A] -> [A ~A] -> ?
mgRemapSig            : [A ~A] -> [A ~A] -> ?
mgRemapDef            : [A ~A] -> [A ~A] -> [[A ~A] [A ~A]]
mgRemapParams         : [A ~A] -> A -> A -> [A ~A] -> [A ~A] -> ?
mgEqId                : A -> A -> A -> [A ~A] -> ?
mgEqNext              : [A ~A] -> A -> A -> [? [? [A [A Int]]]]
mgEqWord              : A -> A -> Int
mgEqIdSyn             : A -> A -> [A ~A] -> ?
mgEqParams            : [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
mgEqParamsGo          : [A ~A] -> [A ~A] -> A -> A -> A -> [A ~A] -> ?
mgEqParamsStep        : [A ~A] -> [A ~A] -> A -> A -> A -> [A ~A] -> ?
mgEqTree              : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqTreeTag           : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A A [A ~A] ?]
mgEqTreeTag2          : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> A -> ?
mgEqCall              : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A A ?]
mgEqCallStep          : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqTree2             : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqPair              : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A A ?]
mgEqPairStep          : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqGet               : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? [A ~A] ?]
mgEqGetStep           : [A ~A] -> [A ~A] -> [A ~A] -> ?
mgEqGetTrail          : [A ~A] -> [A ~A] -> [A ~A] -> ?
mgEqSlice             : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A A ?]
mgEqSliceStep         : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqConsTree          : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqConsTreeTerm      : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqConsTreeGo        : [A ~A] -> A -> [A ~A] -> A -> A -> A -> [A ~A] -> ?
mgEqConsTreeStep      : [A ~A] -> A -> [A ~A] -> A -> A -> A -> [A ~A] -> ?
mgEqSeat              : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqSeatTag           : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A A [A ~A] ?]
mgEqSeatTag2          : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> A -> ?
mgEqSeatBy            : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A A ?]
mgEqSeatByStep        : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqSeatBy2           : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A ?]
mgEqSeatByStep2       : [A ~A] -> A -> [A ~A] -> A -> [A ~A] -> ?
mgEqSeatByDone        : [A ~A] -> A -> [A ~A] -> A -> [A ~A] -> A -> A -> [? [? [A [A Int]]]]
mgEqSeatDefault       : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> [? A [A ~A] A A ?]
mgEqSeatDefaultStep   : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqConsSeat          : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqConsSeatTerm      : [A ~A] -> A -> [A ~A] -> A -> A -> [A ~A] -> ?
mgEqConsSeatGo        : [A ~A] -> A -> [A ~A] -> A -> A -> A -> [A ~A] -> ?
mgEqConsSeatStep      : [A ~A] -> A -> [A ~A] -> A -> A -> A -> [A ~A] -> ?
mgEqPat               : [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
mgEqPatHead           : [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
mgEqPatKind           : [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
mgEqDefPat            : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [? [A ~A] [A ~A] [A ~A] A ?]
mgEqDefPatStep        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
mgEqDefPatStep2       : [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
mgFindMerged          : [A ~A] -> A -> ?
mgFindMergedStep      : [A ~A] -> A -> ?
mgSigConflict         : [A ~A] -> [A ~A] -> ?
mgSigConflict2        : [A ~A] -> [A ~A] -> ?
mgSigConflict3        : [A ~A] -> [A ~A] -> Int
mgAssertKey           : [A ~A] -> ?
mgFoldDefs            : [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> ?
mgFoldDef             : [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> [? [A ~A] A [A ~A] A [[A ~A] [A ~A]] ? ?]
mgFoldDef2            : [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgFoldDef3            : [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgFoldDup             : [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
mgFoldDupSig          : [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> [A ~A] -> [A ~A] -> ?
mgFoldInputs          : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> A -> ?
mgFoldInput           : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> A -> ?
mgFoldInput2          : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> A -> [? [A ~A] A [A ~A] [A ~A] A ?]
mgFoldInput3          : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> A -> [A ~A] -> [? [A ~A] A [A ~A] A [A ~A] ?]
mgFoldInput4          : [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> [A ~A] -> [A ~A] -> ?
mgStubAt              : [A ~A] -> A -> Int
mgEncode              : [A ~A] -> [A ~A] -> [? A]
mgEncodeDefs          : [A ~A] -> [A ~A] -> [? Int [A ~A]]
mgEncodePats          : [A ~A] -> [A ~A] -> [? Int [[A Int] [A ~A]]]
mgEncodeSigs          : [A ~A] -> [A ~A] -> [? Int [[A Int] [A ~A]]]
mgCatEntries          : [A ~A] -> A -> [A ~A] -> ?
mgEncodeTab           : [A ~A] -> [A ~A] -> [? [[A Int] [A ~A]]]
mgCatNames            : [A ~A] -> [A ~A] -> ?
mgNameSeg             : [A ~A] -> ?
mergeWords            : [A ~A] -> [A ~A] -> [? ?]
mgMergeParsed         : [A ~A] -> [A ~A] -> ?
mgMergeFold           : [A ~A] -> [A ~A] -> [A ~A] -> [? ?]
mgMergeDone           : [A ~A] -> [A ~A] -> ?
sizes
mgPush                : 5
mgRecord2             : 8
mgRecAt               : 29
mgRecAtInner          : 6
mgRecord2S            : 8
mgRecord3             : 11
mgRecord4             : 14
mgLenSmall            : 76
mgCat                 : 4
mgHeadW               : 10
mgTailC               : 21
mgLen                 : 57
mgCountC              : 15
mgNth                 : 19
mgRev                 : 6
mgRevGo               : 19
mgEqSeq               : 22
mgEqSeqGo             : 32
mgDrop                : 63
mgJoinSegs            : 9
mgJoinN               : 71
mgDropC               : 17
mgTake                : 7
mgTakeFrom            : 13
mgTakeFromGo          : 31
mgSeg                 : 8
mgAt                  : 142
mgLenW                : 6
mgChunkAt             : 24
mgAtW                 : 40
mgSegW                : 12
mgSegWGo              : 27
mgSegWStep            : 48
mgConsLen             : 13
mgConsLenHead         : 57
mgConsLenGo           : 20
mgConsLenStep         : 21
mgConsSegLen          : 13
mgConsSegLenGo        : 9
mgTreeLen             : 12
mgTreeLenTag          : 157
mgTreeLen2            : 15
mgTreeLen2Go          : 21
mgTreeLen2Done        : 11
mgTreeLenPair         : 15
mgTreeLenPairGo       : 21
mgTreeLenPairDone     : 11
mgTreeLenCall         : 14
mgTreeLenCallGo       : 9
mgTreeLenGet          : 12
mgTreeLenGetGo        : 9
mgTreeLenCons         : 14
mgTreeLenConsGo       : 9
mgTreeLenWrap         : 12
mgTreeLenWrapGo       : 9
mgTreeLenSlice        : 15
mgTreeLenSliceGo      : 23
mgTreeLenSliceGo2     : 24
mgTreeLenSliceDone    : 13
mgSeatLen             : 12
mgSeatLenTag          : 41
mgSeatLenBy           : 14
mgSeatLenByGo         : 9
mgSeatLenBracket      : 14
mgSeatLenBracketGo    : 9
mgSeatLenDefault      : 12
mgSeatLenDefaultGo    : 9
mgItemLen             : 71
mgDefLen              : 15
mgDefLenGo            : 23
mgDefLenDone          : 11
mgPatLen              : 12
mgPatLenTag           : 17
mgPatLenSeats         : 14
mgPatLenSeatsGo       : 9
mgSigLen              : 12
mgSigLenTag           : 29
mgSigLenAssert        : 14
mgSigLenAssertGo      : 9
mgAssertLen           : 14
mgAssertLenGo         : 9
mgConsLenW            : 13
mgConsLenHeadW        : 57
mgConsLenGoW          : 20
mgConsLenStepW        : 21
mgConsSegLenW         : 13
mgConsSegLenGoW       : 9
mgTreeLenW            : 12
mgTreeLenTagW         : 157
mgTreeLen2W           : 15
mgTreeLen2GoW         : 21
mgTreeLen2DoneW       : 11
mgTreeLenPairW        : 15
mgTreeLenPairGoW      : 21
mgTreeLenPairDoneW    : 11
mgTreeLenCallW        : 14
mgTreeLenCallGoW      : 9
mgTreeLenGetW         : 12
mgTreeLenGetGoW       : 9
mgTreeLenConsW        : 14
mgTreeLenConsGoW      : 9
mgTreeLenWrapW        : 12
mgTreeLenWrapGoW      : 9
mgTreeLenSliceW       : 15
mgTreeLenSliceGoW     : 23
mgTreeLenSliceGo2W    : 24
mgTreeLenSliceDoneW   : 13
mgSeatLenW            : 12
mgSeatLenTagW         : 41
mgSeatLenByW          : 14
mgSeatLenByGoW        : 9
mgSeatLenBracketW     : 14
mgSeatLenBracketGoW   : 9
mgSeatLenDefaultW     : 12
mgSeatLenDefaultGoW   : 9
mgItemLenW            : 71
mgDefLenW             : 15
mgDefLenGoW           : 23
mgDefLenDoneW         : 11
mgPatLenW             : 12
mgPatLenTagW          : 17
mgPatLenSeatsW        : 14
mgPatLenSeatsGoW      : 9
mgSigLenW             : 12
mgSigLenTagW          : 29
mgSigLenAssertW       : 14
mgSigLenAssertGoW     : 9
mgAssertLenW          : 14
mgAssertLenGoW        : 9
mgSection             : 13
mgSectionHead         : 90
mgSectionGo           : 19
mgSectionDone         : 48
mgSecItems            : 6
mgSecNext             : 6
mgSecCount            : 6
mgItems               : 31
mgItemsStep           : 41
mgParse               : 25
mgParseDefs           : 13
mgParsePats           : 40
mgParseSig            : 41
mgParseTab            : 42
mgParseDone           : 52
mgParseParallel       : 30
mgParseParallel2      : 30
mgParseZip            : 41
mgZip                 : 44
mgParseAll            : 26
mgParseAllStep        : 46
mgEqName              : 17
mgEqNameCodes         : 11
mgEqNameGo            : 38
mgFindName            : 14
mgFindNameStep        : 27
mgGlobalTab           : 29
mgGlobalTabNames      : 22
mgGlobalTabAdd        : 17
mgValidTree           : 12
mgValidTreeTag        : 191
mgValidId             : 7
mgValidIdNext         : 9
mgValidCall           : 27
mgValidPair           : 11
mgValidPairGo         : 13
mgValidGet            : 12
mgValidGetGo          : 11
mgValidSlice          : 14
mgValidSliceGo        : 13
mgValidConsTree       : 15
mgValidConsTreeGo     : 17
mgValidConsTreeStep   : 18
mgValidSeat           : 12
mgValidSeatTag        : 45
mgValidBy             : 47
mgValidDefault        : 27
mgValidConsSeat       : 15
mgValidConsSeatGo     : 17
mgValidConsSeatStep   : 18
mgValidPat            : 14
mgValidParams         : 31
mgValidDef            : 20
mgValidDef2           : 31
mgValidDef3           : 32
mgValidDef4           : 27
mgValidDefs           : 9
mgValidDefsStep       : 18
mgCollectId           : 11
mgCollectIdAdd        : 15
mgMemI                : 11
mgMemIStep            : 17
mgCollectTree         : 14
mgCollectTreeTag      : 246
mgCollectCall         : 27
mgCollectPair         : 17
mgCollectPairGo       : 21
mgCollectGet          : 17
mgCollectGetGo        : 19
mgCollectSlice        : 20
mgCollectSliceGo      : 21
mgCollectConsTree     : 17
mgCollectConsTreeGo   : 28
mgCollectConsTreeStep : 26
mgCollectSeat         : 14
mgCollectSeatTag      : 58
mgCollectBy           : 52
mgCollectDefault      : 29
mgCollectConsSeat     : 17
mgCollectConsSeatGo   : 28
mgCollectConsSeatStep : 26
mgCollectPat          : 23
mgCollectParams       : 35
mgCollectDef          : 23
mgCollectDef2         : 34
mgCollectDef3         : 40
mgCollectDef4         : 31
mgCollectDefs         : 26
mgSynAssoc            : 10
mgSynAssocGo          : 29
mgAssocFind           : 13
mgAssocFindStep       : 29
mgChunkW              : 22
mgChunkGo             : 37
mgGroupChunks         : 9
mgGroupChunksGo       : 23
mgTakeC               : 26
mgMin                 : 7
mgIdMap               : 16
mgIdMapGo             : 29
mgRemapId             : 40
mgRemapTree           : 13
mgRemapTreeTag        : 216
mgRemapWrap           : 17
mgRemapWrapGo         : 22
mgRemapWrapCons       : 16
mgRemapCall           : 18
mgRemapCallGo         : 41
mgRemapTree2          : 19
mgRemapTree2Go        : 26
mgRemapTree2Done      : 41
mgRemapTreePair       : 19
mgRemapTreePairGo     : 25
mgRemapTreePairDone   : 28
mgRemapTreeGet        : 18
mgRemapTreeGetGo      : 41
mgRemapTreeSlice      : 18
mgRemapTreeSliceGo    : 26
mgRemapTreeSliceGo2   : 25
mgRemapTreeSliceDone  : 33
mgRemapConsTree       : 32
mgRemapConsTreeGo     : 27
mgRemapConsTreeStep   : 31
mgRemapSeat           : 13
mgRemapSeatTag        : 61
mgRemapSeatDefault    : 19
mgRemapSeatDefaultGo  : 37
mgRemapSeatBy         : 75
mgRemapConsSeat       : 32
mgRemapConsSeatGo     : 27
mgRemapConsSeatStep   : 31
mgRemapPat            : 28
mgRemapSig            : 55
mgRemapDef            : 54
mgRemapParams         : 38
mgEqId                : 22
mgEqNext              : 24
mgEqWord              : 7
mgEqIdSyn             : 40
mgEqParams            : 36
mgEqParamsGo          : 40
mgEqParamsStep        : 35
mgEqTree              : 31
mgEqTreeTag           : 16
mgEqTreeTag2          : 348
mgEqCall              : 36
mgEqCallStep          : 31
mgEqTree2             : 43
mgEqPair              : 24
mgEqPairStep          : 39
mgEqGet               : 27
mgEqGetStep           : 17
mgEqGetTrail          : 60
mgEqSlice             : 30
mgEqSliceStep         : 39
mgEqConsTree          : 31
mgEqConsTreeTerm      : 49
mgEqConsTreeGo        : 41
mgEqConsTreeStep      : 44
mgEqSeat              : 31
mgEqSeatTag           : 16
mgEqSeatTag2          : 82
mgEqSeatBy            : 36
mgEqSeatByStep        : 25
mgEqSeatBy2           : 35
mgEqSeatByStep2       : 41
mgEqSeatByDone        : 53
mgEqSeatDefault       : 36
mgEqSeatDefaultStep   : 35
mgEqConsSeat          : 31
mgEqConsSeatTerm      : 49
mgEqConsSeatGo        : 41
mgEqConsSeatStep      : 44
mgEqPat               : 31
mgEqPatHead           : 25
mgEqPatKind           : 28
mgEqDefPat            : 20
mgEqDefPatStep        : 32
mgEqDefPatStep2       : 50
mgFindMerged          : 11
mgFindMergedStep      : 24
mgSigConflict         : 23
mgSigConflict2        : 23
mgSigConflict3        : 20
mgAssertKey           : 17
mgFoldDefs            : 23
mgFoldDef             : 52
mgFoldDef2            : 47
mgFoldDef3            : 45
mgFoldDup             : 63
mgFoldDupSig          : 52
mgFoldInputs          : 24
mgFoldInput           : 37
mgFoldInput2          : 38
mgFoldInput3          : 64
mgFoldInput4          : 41
mgStubAt              : 12
mgEncode              : 37
mgEncodeDefs          : 7
mgEncodePats          : 16
mgEncodeSigs          : 16
mgCatEntries          : 26
mgEncodeTab           : 15
mgCatNames            : 22
mgNameSeg             : 27
mergeWords            : 12
mgMergeParsed         : 39
mgMergeFold           : 26
mgMergeDone           : 35