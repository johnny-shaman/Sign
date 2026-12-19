pkgTab              : ?
decodePkgs          : [A ~A] -> ?
decodePkg           : [A ~A] -> [? [A [A ~A]]]
decodePkgName       : [A ~A] -> A -> ?
decodePkgSrc        : [[A ~A] [A ~A] ~[A ~A]] -> [? [A [A ~A]] [A [A ~A]]]
decodePkgPair       : [A ~A] -> [A ~A] -> A -> [? [? A ?]]
decodePkgDone       : [A ~A] -> [[A ~A] [A ~A] ~[A ~A]] -> [A ? [[A ~A] [A ~A]]]
codesTake           : [A ~A] -> A -> [A ~A] -> ?
preI                : [A ~A] -> A -> ?
revTake             : [A ~A] -> ?
revTakeJoin         : [A ~A] -> [A ~A] -> ?
revBlockI           : [A ~A] -> A -> [? A Int]
revBlockIGo         : [A ~A] -> A -> [A ~A] -> ?
normEnd             : [A ~A] -> ?
pkgSrcOf            : [A ~A] -> [? [A ~A]]
pkgSrcGo            : [A ~A] -> [A ~A] -> ?
pkgSrcHit           : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
pkgHas              : [A ~A] -> [? [A ~A]]
pkgHasGo            : [A ~A] -> [A ~A] -> ?
pkgHasHit           : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
memCodes            : [A ~A] -> [A ~A] -> ?
tabCodes            : [A ~A] -> A -> [A [A ~A] A]
intern              : [A ~A] -> [A ~A] -> [? [A ~A] [A [A ~A] [A ~A]]]
internGo            : [A ~A] -> [A ~A] -> A -> ?
pkgPrefix           : [A [A [A [A [A Int Int] Int] Int] Int] Int]
hidCodes            : [A ~A] -> [A ~A] -> [A [A [A [A [A [A [A Int Int] Int] Int] Int] Int] [A ~A]] [A [A Int Int] [A ~A]]]
k3                  : [A ~A] -> A
p3                  : [A ~A] -> [A [A [A [A ~A]]]]
stSigOf             : [A ~A] -> ?
stSigPair           : [[[A ~A] [A ~A] [A ~A] A [A ~A]] ~[[A ~A] [A ~A] [A ~A] A [A ~A]]] -> [[A ~A] [A ~A] [A ~A] Int]
stSigGo             : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stSigChar           : A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stSigLine           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stSigLineGo         : [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] [A ~A] A [A ~A]] -> ?
stSigEntry          : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A]]
stSigEntryGo        : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stSigEntryGo2       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stSec               : [[A ~A] [A ~A] [A ~A] A [A ~A]] -> A
stSigEntryId        : A -> [A ~A] -> [[A ~A] [A ~A] [A ~A] A [A ~A]] -> ?
stAssertEntry       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A]]
stAssertEntryGo     : [[A ~A] A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] [A ~A] A [A ~A]] -> ?
stAssertAdd         : A -> A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
stSplitDot          : [A ~A] -> [A ~A] -> ?
stSplitDotStep      : [A ~A] -> [A ~A] -> ?
stSkipSp            : [A ~A] -> ?
stSkipSpStep        : [A ~A] -> ?
stWord              : [A ~A] -> [A ~A] -> ?
stWordStep          : [A ~A] -> [A ~A] -> ?
stWordChar          : A -> Int
stNumParse          : [A ~A] -> A -> ?
stNumParseStep      : [A ~A] -> A -> ?
stShapes            : [A ~A] -> ?
stShapesHead        : [[A ~A] [A ~A] ~[A ~A]] -> ?
stShapesGo          : [A ~A] -> [A ~A] -> ?
stShapesStep        : [A ~A] -> [A ~A] -> ?
stShapesTail        : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> ?
stShapesTailKind    : [A ~A] -> [A ~A] -> [? Int [A ~A]]
stShapesLen         : [A [A ~A] ~[A ~A]] -> [A ~A] -> [? A [A ~A]]
stShapesBracket     : [A ~A] -> A -> [A ~A] -> ?
stShapesBracketStep : [A ~A] -> A -> [A ~A] -> ?
stShapesKindGo      : [A [A ~A] ~[A ~A]] -> A -> [A ~A] -> ?
stKind              : [A ~A] -> ?
stKindWord          : [[A ~A] [A ~A] ~[A ~A]] -> ?
stKindRecord        : [A ~A] -> ?
stKindRecordStep    : [A ~A] -> ?
stSkipBalanced      : [A ~A] -> A -> ?
stSkipBalancedStep  : [A ~A] -> A -> ?
stNumGo             : [A ~A] -> A -> ?
stSplit             : [A ~A] -> [A ~A] -> ?
revI                : [A ~A] -> [A ~A] -> ?
stArity             : [A ~A] -> A -> A -> ?
stArityStep         : A -> [A ~A] -> A -> A -> ?
stArityGt           : [A ~A] -> A -> A -> ?
stArityGtStep       : A -> [A ~A] -> A -> A -> ?
stArityN            : [A ~A] -> A
stArityFst          : [A ~A] -> A
sigWithSt           : [A ~A] -> [[A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [? [? [? A] [? A] [A ~A] Int]]
stIdxOf             : [A ~A] -> [A ~A] -> ?
stIdxPut            : [A ~A] -> [A ~A] -> [A [A ~A] A [A ~A]]
stIdxKey            : [A A ~A] -> A
stMerge             : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stMergeStep         : [A A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stAssertOf          : [A ~A] -> A -> [A ~A] -> ?
stAssertOfStep      : [A ~A] -> A -> [A ~A] -> ?
stAssertOfEntry     : [A A [A ~A] ~[A ~A]] -> [A ~A] -> A -> [A ~A] -> ?
stArityOf           : [A ~A] -> A -> A -> [? A]
stArityOfR          : A -> A -> A
stLookup            : [A ~A] -> A -> [? A A]
stLookupGo          : [[A ~A] [A ~A] ~[A ~A]] -> A -> A -> ?
stLookupIn          : [A ~A] -> A -> ?
stLookupInGo        : A -> [A ~A] -> A -> ?
stEqId              : [A A ~A] -> A -> A
recCountsOf         : [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] Int]
recCountsGo         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
recCountOf          : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A [A ~A] Int]]
recCountHead        : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
recCountDown        : A -> [A ~A] -> [A ~A] -> [A ~A] -> [([A ~A] -> A -> ?) [A ~A] [(A -> [A ~A] -> [? A [A ~A] A]) A [A ~A]]]
recCountDownGo      : A -> [A ~A] -> A -> ?
firstParam          : [A ~A] -> A
cdShape             : A -> A -> [A ~A] -> [? A [A ~A] A]
cdShapeGo           : A -> A -> [A ~A] -> A -> ?
cdShapeBlock        : A -> A -> [A [A ~A] ~[A ~A]] -> Int
cdRowsExit          : [A ~A] -> A -> ?
cdRowsExitGo        : [A ~A] -> [A ~A] -> A -> ?
cdRowExit           : [A [A ~A] [A ~A] ~[A ~A]] -> A -> ?
cdCondExit          : [A ~A] -> A -> [? A A]
cdCondExitGo        : [A ~A] -> A -> A -> ?
cdCondExitCmp       : [A A [A ~A] [A ~A] ~[A ~A]] -> A -> Int
isNameD             : [A A ~A] -> A -> Int
isLitU              : [A ~A] -> A -> [? A A]
isLitUGo            : [A ~A] -> A -> A -> ?
isLitUInner         : [A [A ~A] ~[A ~A]] -> A -> [? A A]
isLitLeaf           : [A A ~A] -> A -> Int
isDecU              : [A ~A] -> A -> [? A A]
isDecUGo            : [A ~A] -> A -> A -> ?
isDecUInner         : [A [A ~A] ~[A ~A]] -> A -> [? A A]
isDecUBin           : [A A [A ~A] [A ~A] ~[A ~A]] -> A -> Int
cdRowsStep          : [A ~A] -> A -> A -> ?
cdRowsStepGo        : [A ~A] -> [A ~A] -> A -> A -> ?
cdStepRow           : [A [A ~A] [A ~A] ~[A ~A]] -> A -> A -> ?
cdStepRowB          : [A ~A] -> [A ~A] -> A -> A -> ?
cdStepIn            : [A ~A] -> A -> A -> [? A A A]
cdStepInGo          : [A ~A] -> A -> A -> A -> ?
cdStepBin           : [A A [A ~A] [A ~A] ~[A ~A]] -> A -> A -> ?
cdStepLogic         : [A [A ~A] [A ~A] ~[A ~A]] -> A -> A -> ?
cdStepCall          : [A A [A ~A] ~[A ~A]] -> A -> A -> [? A A]
cdStepCallSelf      : [A ~A] -> A -> A -> ?
cdArgDec            : [A ~A] -> A -> ?
cdStepArgs          : [A ~A] -> A -> A -> ?
cdStepArgsGo        : [A ~A] -> [A ~A] -> A -> A -> ?
cdStepGet           : [A [A ~A] A ~A] -> A -> A -> [? A A A]
cdStepSlice         : [A [A ~A] [A ~A] [A ~A] ~[A ~A]] -> A -> A -> ?
cdStepSliceGo       : [A ~A] -> [A ~A] -> A -> A -> ?
cdStepBracket       : [A [A ~A] ~[A ~A]] -> A -> A -> [? A A A]
cdStepBlock         : [A [A ~A] ~[A ~A]] -> A -> A -> ?
firstCallCount      : [A ~A] -> A -> [? A]
firstCallGo         : [A ~A] -> A -> ?
firstCallOne        : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> A -> ?
firstCallHit        : A -> [A ~A] -> A -> ?
firstCallIn         : [A ~A] -> A -> [? A A]
firstCallInGo       : [A ~A] -> A -> A -> ?
fcCall              : [A A [A ~A] ~[A ~A]] -> A -> ?
fcArgLit            : [A ~A] -> ?
fcArgLitGo          : [A ~A] -> [(A -> A) A]
fcArgLitU           : [A A ~A] -> A -> A
fcNonNeg            : A -> A
fcBin               : [A A [A ~A] [A ~A] ~[A ~A]] -> A -> [A [A ~A] A]
fcLogic             : [A [A ~A] [A ~A] ~[A ~A]] -> A -> [A [A ~A] A]
fcPick              : A -> [A ~A] -> A -> A
fcGet               : [A [A ~A] A ~A] -> A -> [? A A]
fcSlice             : [A [A ~A] [A ~A] [A ~A] ~[A ~A]] -> A -> [(A -> A) [A ~A] [A ~A] A]
fcSliceGo           : A -> [A ~A] -> [A ~A] -> A -> A
fcBracket           : [A [A ~A] ~[A ~A]] -> A -> [? A A]
fcItems             : [A ~A] -> A -> ?
fcItemsGo           : [A ~A] -> [A ~A] -> A -> [? [A ~A] A]
fcItemsHit          : A -> [A ~A] -> A -> ?
fcBlock             : [A [A ~A] ~[A ~A]] -> A -> [? A]
fcRows              : [A ~A] -> A -> ?
fcRowsGo            : [A ~A] -> [A ~A] -> A -> [? [A ~A] A]
fcRowsHit           : A -> [A ~A] -> A -> ?
fcRow               : [A [A ~A] [A ~A] ~[A ~A]] -> A -> ?
stage1Of            : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stage1Join          : [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A]]
stage1Pass          : [[A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A]]
stage1PassGo        : [[A ~A] [A ~A] [A ~A] A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stage1Fix           : [[A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [? [A ~A] [A ~A]]
stage1FixGo         : [[A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [[[A ~A] [A ~A] [A ~A] [A ~A] [? [A ~A] [A ~A] Int] Int] [A ~A] Int]
fixAliases          : A -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] ? ? [A ~A] Int]
fixAliasesGo        : A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
fixAliasOne         : A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] A [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A]]]
fixAliasTwo         : A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [[A ~A] [A ~A] [A ~A] A ~A] -> ?
fixAliasStep        : A -> [A ~A] -> [A ~A] -> [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
fixAliasT           : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> A -> ?
fixAliasL           : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> A -> A -> ?
fixAliasM           : [A ~A] -> A -> [A ~A] -> [A ~A] -> A -> [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> ?
fixEtaStep          : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
fixEtaGo            : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> A -> A -> A -> [? [A ~A] A [A ~A] [A ~A] [A ~A] A A A A [A ~A]]
fixEtaCall          : [A ~A] -> [A ~A] -> A -> [A ~A] -> [A ~A] -> [A ~A] -> A -> A -> A -> A -> [A ~A] -> ?
fixEtaMake          : A -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [A ~A] -> A -> A -> [[A [? Int A [A ~A]] [Int A [? [? A]]]] [? [? A]] [A ~A] Int]
etaParams           : A -> A -> A -> [A ~A] -> ?
etaSeatTrees        : A -> A -> [? A Int]
etaSeatTreesGo      : A -> A -> [A ~A] -> ?
etaAppend           : [A ~A] -> [A ~A] -> ?
seatsPlain          : [A ~A] -> ?
nameArgs            : [A ~A] -> ?
nameArgsGo          : [A ~A] -> ?
defIndex            : [A ~A] -> A -> A -> ?
nthCons             : [A ~A] -> A -> ?
defAt               : [A ~A] -> A -> ?
sigPatch            : [A ~A] -> A -> A -> ?
sigPatchHit         : [A ~A] -> [A ~A] -> A -> A -> ?
sigEntryArity       : [A ~A] -> A -> ?
sigEntryFull        : [A ~A] -> A -> ?
sigEntryFullHit     : [A ~A] -> [A ~A] -> A -> ?
sigEntryNorm        : [A ~A] -> ?
joinSig             : [A ~A] -> [A ~A] -> ?
pkgStage1           : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [? [A ~A]]]
pkgStage1Go         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
pkgStage1Run        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [([A ~A] -> [[A ~A] [A ~A] ~[A ~A]] -> [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A] Int]) [A ~A] [A [A ~A] [A ~A]]]
pkgStage1Run2       : [A ~A] -> [A ~A] -> [[A ~A] [A ~A] ~[A ~A]] -> [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A] Int]
pkgStage1Join       : [[[A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] [A ~A] ~[A ~A]] -> [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A] Int]
segSplit            : [A ~A] -> ?
segSplitRev         : [[A ~A] [A ~A] ~[A ~A]] -> [[A [A ~A]] [A ~A] Int]
segSplitGo          : [A ~A] -> [A ~A] -> ?
joinSegs            : [A ~A] -> ?
joinSegsSnd         : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A]
joinSegsGo          : [A ~A] -> [A ~A] -> ?
localsOf            : [A ~A] -> ?
locFst              : [[A ~A] ~[A ~A]] -> [A ~A]
localsWalk          : [A ~A] -> [A ~A] -> ?
localsOne           : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> ?
localsAdd           : [A ~A] -> [A ~A] -> [? [A ~A] ?]
localsAddGo         : [A ~A] -> [A ~A] -> A -> ?
segDefId            : [A ~A] -> ?
segDefIdGo          : [A ~A] -> ?
segDefColon         : [A ~A] -> ?
segImport           : [A ~A] -> [A ~A] -> ?
segImportGo         : [A ~A] -> [A ~A] -> A -> ?
segImportMid        : [A ~A] -> [A ~A] -> ?
segImportEnd        : [A ~A] -> [A ~A] -> ?
segImportTail       : [A ~A] -> [A ~A] -> [A ~A] -> ?
expandToks          : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] Int ? ? ? ? Int]
expandSegs          : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
expandSeg           : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A]]
expandSegKind       : [[A ~A] A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A]]
expandImport        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
expandImportGo      : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [? [A ~A] [? [? Int]] [A ~A] [A ~A]]]
expandImportFilter  : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] [A ~A] ~[A ~A]] -> ?
joinIds             : [A ~A] -> [A ~A] -> ?
sigEntries          : [A ~A] -> [A ~A] -> [A ~A] -> ?
markIds             : [A ~A] -> [A ~A] -> ?
spreadFix           : [A ~A] -> [A ~A] -> [? [A ~A] [? [A ~A]]]
spreadFixGo         : [A ~A] -> [A ~A] -> [A ~A] -> ?
spreadPass          : [A ~A] -> [A ~A] -> ?
addRefs             : [A ~A] -> [A ~A] -> ?
filterSpread        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A] ? ? ?]
filterSpreadGo      : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
collectRefs         : [A ~A] -> [A ~A] -> [A ~A] -> ?
collectRefsAt       : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [? [A ~A] [A ~A]]]
collectRefsPull     : [A ~A] -> [A ~A] -> [A ~A] -> ?
collectRefsAdd      : [A ~A] -> A -> [A ~A] -> A -> ?
collectRefsAddGo    : [A ~A] -> [A ~A] -> [A ~A] -> ?
collectRefsHold     : [A ~A] -> [A ~A] -> [A ~A] -> ?
collectRefsHoldGo   : [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
collectRefsHoldPk   : [A ~A] -> [A ~A] -> [A ~A] -> ?
ensureAll           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
ensureOne           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
ensureInfo          : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [? [A ~A] [A ~A] [? [A ~A]]]]
ensureInfoGo        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [? [A ~A] [A ~A]]]
ensureInfoMap       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] ~[A ~A]] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [? [A ~A] [A [A ~A] [A ~A]]]]
ensureInfoStruct    : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A [A ~A] ~[A ~A]] -> ?
ensureNew           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [? [A ~A] [A ~A] [? [A ~A]]]]
ensureNewGo         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> ?
dsAny               : [A ~A] -> Int
ensureNewMap        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [[A ~A] [A ~A] ~[A ~A]] -> [? [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [A ~A] [? [A ~A] [A [A ~A] [A ~A]]] [? [A ~A]]]
ensureNewStruct     : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A [A ~A] ~[A ~A]] -> [A ~A] -> ?
joinDefs            : [A ~A] -> [A ~A] -> [A ~A] -> ?
joinSigE            : [A ~A] -> [A ~A] -> [A ~A] -> ?
hidSig              : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
structItems         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
pkgMap              : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] ?]
pkgMapGo            : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
pkgMapOne           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [? [A ~A] [A [A ~A] [A ~A]]] [A ~A]]
pkgMapTwo           : [A ~A] -> [A ~A] -> [A ~A] -> [A [A ~A] ~[A ~A]] -> [A ~A] -> ?
mapGet              : [A ~A] -> A -> ?
renameDefs          : [A ~A] -> [A ~A] -> ?
renameDef           : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [? [A ~A] [? [A ~A] [A ~A]]]
renameTree          : [A ~A] -> [A ~A] -> [A ~A] -> ?
renameName          : [A ~A] -> [A A ~A] -> [A ~A] -> [Int [? A [A ~A]]]
renameBin           : [A ~A] -> [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A A ? ?]
renameLogic         : [A ~A] -> [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ? ?]
renameCall          : [A ~A] -> [A A [A ~A] ~[A ~A]] -> [A ~A] -> [A [? A [A ~A]] [? [A ~A] [A ~A]]]
renameGet           : [A ~A] -> [A [A ~A] A ~A] -> [A ~A] -> [A ? A]
renameSliceB        : [A ~A] -> [A [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ? ? ?]
renameBracket       : [A ~A] -> [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ?]
renameSeq           : [A ~A] -> [A [A ~A] ~[A ~A]] -> [A ~A] -> [A [? [A ~A] [A ~A]]]
renameBlock         : [A ~A] -> [A [A ~A] ~[A ~A]] -> [A ~A] -> [A [? [A ~A] [A ~A]]]
renameArgs          : [A ~A] -> [A ~A] -> [A ~A] -> ?
renameRows          : [A ~A] -> [A ~A] -> [A ~A] -> ?
renameRow           : [A ~A] -> [A ~A] -> [A ~A] -> ?
renameRowB          : [A ~A] -> [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ? ?]
renameRowV          : [A ~A] -> [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ?]
mapName             : [A ~A] -> A -> [A ~A] -> ?
expandRefs          : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
expandRefsHit       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
stopSeg             : [A ~A] -> ?
stopSegGo           : [A ~A] -> [A ~A] -> ?
stopSegStep         : [A ~A] -> [A ~A] -> A -> A -> ?
stopSegBody         : [A ~A] -> [A ~A] -> ?
stopHasQ            : [A ~A] -> ?
stopHasQStep        : [A ~A] -> A -> A -> ?
stopSegKeepQ        : [A ~A] -> [A ~A] -> ?
stopSegKeepQStep    : [A ~A] -> [A ~A] -> A -> A -> ?
stopPullName        : [A ~A] -> ?
stopPullTail        : [A ~A] -> ?
stopPullTailStep    : [A ~A] -> [A ~A] -> ?
stopVoidSeg         : [A ~A] -> [A [A [A [A [A ~A] [Int Int]] [Int Int]] [Int Int]] [Int Int]]
stopVoidTail        : [A ~A] -> [A [A [A [A [A ~A] [Int Int]] [Int Int]] [Int Int]] [Int Int]]
rewriteToks         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A [? [A ~A] [A ~A] [A ~A]]]
rewriteGo           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
rewriteStep         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
rewriteStepHold     : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
pullAt              : [A ~A] -> [A ~A] -> [A ~A] -> ?
pullAtGo            : [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
pullHid             : [[A ~A] A ~A] -> [A ~A] -> [A ~A] -> ?
pullHidGo           : [[A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [? [A ~A] [A ~A]]]
pullHidMap          : [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
holdAt              : [A ~A] -> [A ~A] -> [A ~A] -> ?
holdAtGo            : [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
holdAtPk            : [A ~A] -> [A ~A] -> [A ~A] -> ?
holdAtInfo          : [[A ~A] A ~A] -> A
infoOf              : [A ~A] -> [A ~A] -> ?
infoOfHit           : [[A ~A] [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
defIdByCodes        : [A ~A] -> [A ~A] -> [A ~A] -> ?
inputs
convAll             : A
pkgs                : A
push                : A
tailC               : A
headW               : A
snoc                : A
dropC               : A
joinW               : A
headC               : A
eqCons              : A
nthC                : A
find                : A
countC              : A
snocI               : A
stText              : A
bkOf                : A
findBk              : A
memI                : A
revCons             : A
buildSig            : A
bkEmpty             : A
bkPut               : A
refsDef             : A
sigArity            : A
parseProgram        : A
maxI                : A
lexFrom             : A
k0                  : A
k1                  : A
p1                  : A
joinC               : A
p0                  : A
k2                  : A
p2                  : A
dropN               : A
joinList            : A
appendDef           : A
indexOf             : A
sizes
pkgTab              : 6
decodePkgs          : 17
decodePkg           : 13
decodePkgName       : 20
decodePkgSrc        : 14
decodePkgPair       : 22
decodePkgDone       : 12
codesTake           : 35
preI                : 13
revTake             : 19
revTakeJoin         : 24
revBlockI           : 8
revBlockIGo         : 28
normEnd             : 15
pkgSrcOf            : 7
pkgSrcGo            : 23
pkgSrcHit           : 18
pkgHas              : 7
pkgHasGo            : 15
pkgHasHit           : 18
memCodes            : 26
tabCodes            : 9
intern              : 12
internGo            : 23
pkgPrefix           : 20
hidCodes            : 18
k3                  : 17
p3                  : 17
stSigOf             : 96
stSigPair           : 8
stSigGo             : 35
stSigChar           : 42
stSigLine           : 13
stSigLineGo         : 213
stSigEntry          : 14
stSigEntryGo        : 13
stSigEntryGo2       : 25
stSec               : 3
stSigEntryId        : 145
stAssertEntry       : 14
stAssertEntryGo     : 33
stAssertAdd         : 26
stSplitDot          : 19
stSplitDotStep      : 37
stSkipSp            : 9
stSkipSpStep        : 14
stWord              : 28
stWordStep          : 33
stWordChar          : 23
stNumParse          : 24
stNumParseStep      : 39
stShapes            : 13
stShapesHead        : 41
stShapesGo          : 19
stShapesStep        : 35
stShapesTail        : 29
stShapesTailKind    : 11
stShapesLen         : 11
stShapesBracket     : 14
stShapesBracketStep : 23
stShapesKindGo      : 18
stKind              : 13
stKindWord          : 65
stKindRecord        : 19
stKindRecordStep    : 25
stSkipBalanced      : 15
stSkipBalancedStep  : 58
stNumGo             : 50
stSplit             : 55
revI                : 19
stArity             : 22
stArityStep         : 74
stArityGt           : 22
stArityGtStep       : 22
stArityN            : 12
stArityFst          : 3
sigWithSt           : 28
stIdxOf             : 22
stIdxPut            : 13
stIdxKey            : 3
stMerge             : 23
stMergeStep         : 45
stAssertOf          : 12
stAssertOfStep      : 30
stAssertOfEntry     : 18
stArityOf           : 12
stArityOfR          : 7
stLookup            : 11
stLookupGo          : 20
stLookupIn          : 23
stLookupInGo        : 11
stEqId              : 7
recCountsOf         : 9
recCountsGo         : 31
recCountOf          : 13
recCountHead        : 28
recCountDown        : 16
recCountDownGo      : 17
firstParam          : 9
cdShape             : 12
cdShapeGo           : 12
cdShapeBlock        : 22
cdRowsExit          : 18
cdRowsExitGo        : 16
cdRowExit           : 11
cdCondExit          : 11
cdCondExitGo        : 11
cdCondExitCmp       : 26
isNameD             : 11
isLitU              : 11
isLitUGo            : 15
isLitUInner         : 7
isLitLeaf           : 11
isDecU              : 11
isDecUGo            : 19
isDecUInner         : 7
isDecUBin           : 26
cdRowsStep          : 19
cdRowsStepGo        : 19
cdStepRow           : 18
cdStepRowB          : 18
cdStepIn            : 12
cdStepInGo          : 120
cdStepBin           : 20
cdStepLogic         : 20
cdStepCall          : 17
cdStepCallSelf      : 17
cdArgDec            : 14
cdStepArgs          : 19
cdStepArgsGo        : 20
cdStepGet           : 9
cdStepSlice         : 20
cdStepSliceGo       : 20
cdStepBracket       : 9
cdStepBlock         : 9
firstCallCount      : 7
firstCallGo         : 18
firstCallOne        : 21
firstCallHit        : 15
firstCallIn         : 11
firstCallInGo       : 107
fcCall              : 13
fcArgLit            : 12
fcArgLitGo          : 10
fcArgLitU           : 15
fcNonNeg            : 7
fcBin               : 13
fcLogic             : 13
fcPick              : 11
fcGet               : 7
fcSlice             : 14
fcSliceGo           : 18
fcBracket           : 7
fcItems             : 18
fcItemsGo           : 13
fcItemsHit          : 11
fcBlock             : 7
fcRows              : 18
fcRowsGo            : 13
fcRowsHit           : 11
fcRow               : 22
stage1Of            : 66
stage1Join          : 32
stage1Pass          : 21
stage1PassGo        : 42
stage1Fix           : 18
stage1FixGo         : 18
fixAliases          : 33
fixAliasesGo        : 33
fixAliasOne         : 27
fixAliasTwo         : 41
fixAliasStep        : 45
fixAliasT           : 48
fixAliasL           : 35
fixAliasM           : 43
fixEtaStep          : 42
fixEtaGo            : 16
fixEtaCall          : 69
fixEtaMake          : 40
etaParams           : 25
etaSeatTrees        : 11
etaSeatTreesGo      : 24
etaAppend           : 19
seatsPlain          : 21
nameArgs            : 9
nameArgsGo          : 41
defIndex            : 29
nthCons             : 19
defAt               : 14
sigPatch            : 24
sigPatchHit         : 37
sigEntryArity       : 33
sigEntryFull        : 28
sigEntryFullHit     : 18
sigEntryNorm        : 24
joinSig             : 21
pkgStage1           : 11
pkgStage1Go         : 56
pkgStage1Run        : 12
pkgStage1Run2       : 50
pkgStage1Join       : 10
segSplit            : 10
segSplitRev         : 9
segSplitGo          : 65
joinSegs            : 22
joinSegsSnd         : 3
joinSegsGo          : 29
localsOf            : 10
locFst              : 3
localsWalk          : 17
localsOne           : 12
localsAdd           : 10
localsAddGo         : 10
segDefId            : 22
segDefIdGo          : 30
segDefColon         : 19
segImport           : 38
segImportGo         : 28
segImportMid        : 34
segImportEnd        : 31
segImportTail       : 66
expandToks          : 51
expandSegs          : 33
expandSeg           : 22
expandSegKind       : 33
expandImport        : 52
expandImportGo      : 35
expandImportFilter  : 46
joinIds             : 21
sigEntries          : 27
markIds             : 24
spreadFix           : 13
spreadFixGo         : 17
spreadPass          : 48
addRefs             : 40
filterSpread        : 40
filterSpreadGo      : 123
collectRefs         : 22
collectRefsAt       : 14
collectRefsPull     : 50
collectRefsAdd      : 20
collectRefsAddGo    : 13
collectRefsHold     : 26
collectRefsHoldGo   : 16
collectRefsHoldPk   : 31
ensureAll           : 32
ensureOne           : 34
ensureInfo          : 20
ensureInfoGo        : 21
ensureInfoMap       : 24
ensureInfoStruct    : 28
ensureNew           : 21
ensureNewGo         : 51
dsAny               : 7
ensureNewMap        : 33
ensureNewStruct     : 84
joinDefs            : 26
joinSigE            : 26
hidSig              : 44
structItems         : 61
pkgMap              : 18
pkgMapGo            : 21
pkgMapOne           : 27
pkgMapTwo           : 23
mapGet              : 29
renameDefs          : 32
renameDef           : 16
renameTree          : 163
renameName          : 11
renameBin           : 20
renameLogic         : 19
renameCall          : 17
renameGet           : 13
renameSliceB        : 26
renameBracket       : 12
renameSeq           : 11
renameBlock         : 11
renameArgs          : 36
renameRows          : 35
renameRow           : 19
renameRowB          : 19
renameRowV          : 12
mapName             : 15
expandRefs          : 51
expandRefsHit       : 55
stopSeg             : 34
stopSegGo           : 21
stopSegStep         : 39
stopSegBody         : 41
stopHasQ            : 18
stopHasQStep        : 20
stopSegKeepQ        : 21
stopSegKeepQStep    : 34
stopPullName        : 40
stopPullTail        : 21
stopPullTailStep    : 12
stopVoidSeg         : 12
stopVoidTail        : 30
rewriteToks         : 12
rewriteGo           : 20
rewriteStep         : 38
rewriteStepHold     : 41
pullAt              : 47
pullAtGo            : 35
pullHid             : 12
pullHidGo           : 15
pullHidMap          : 11
holdAt              : 26
holdAtGo            : 16
holdAtPk            : 31
holdAtInfo          : 9
infoOf              : 28
infoOfHit           : 24
defIdByCodes        : 40