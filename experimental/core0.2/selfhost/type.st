lexed               : [A A]
tokens              : [A [A [A A]]]
names               : [A [A A]]
tySig               : [A [A [A [A A]]]]
tyPp                : [A [A [A [A [A A]]]] ? ? ? [A [A [A A]]]]
tyGood              : [([A ~A] -> [A ~A] -> [? [A ~A] [A [A ~A]] Int]) [A ~A] [A [A A]]]
tyInIds             : ?
tyInEnv             : ?
tyDEnv0             : ?
tyDEnv              : [? ? Int]
st                  : [? ? [? ? Int] ? [A [A A]]]
tyPpDefs            : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A]
tyPpPats            : [[A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A]
tyGoodDefs          : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A [A ~A]] Int]
tyGoodGo            : [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
tyGoodStep          : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
tyEntryId           : [[A ~A] [A ~A] ~[A ~A]] -> A
tyRawDef            : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A]
tyMkEnvA            : [A ~A] -> [? Int]
tyMkEnvGo           : [A ~A] -> [A ~A] -> ?
tyDefIdList         : [A ~A] -> [? Int]
tyDefIdGo           : [A ~A] -> [A ~A] -> ?
tyLookup            : [A ~A] -> A -> [? A]
tyLookupGo          : [A ~A] -> A -> ?
tyLookupStep        : [A [A ~A] ~[A ~A]] -> [A ~A] -> A -> ?
tyInputIds          : [A ~A] -> [? [? Int]]
tyAllRefs           : [A ~A] -> [? Int]
tyAllRefsGo         : [A ~A] -> [A ~A] -> ?
tyInputFilter       : [A ~A] -> [A ~A] -> [? [A ~A] Int]
tyInputFilterGo     : [A ~A] -> [A ~A] -> [A ~A] -> ?
tyInputKeep         : A -> [A ~A] -> [A ~A] -> ?
tyRevI              : [A ~A] -> [A ~A] -> ?
tySolve             : [A ~A] -> [A ~A] -> A -> [? [? [A ~A]] [A ~A] A]
tySolveGo           : [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
tyRound             : [A ~A] -> [A ~A] -> [? [A ~A] Int]
tyRoundGo           : [A ~A] -> [A ~A] -> [A ~A] -> ?
tyDefType           : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [? [A ~A] [A ~A]]
tyDefTypeGo         : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [? [A ~A] ?]]
tyDefTypePins       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [? [? [A ~A]] [A ~A]]]
tyBoundIds          : [A ~A] -> ?
tyFold              : [A ~A] -> [A ~A] -> ?
tySeats             : [A ~A] -> [A [? Int]]
tySeatsGo           : [A ~A] -> [A ~A] -> ?
tySeatDesc          : [A ~A] -> ?
tySeatTypes         : [A ~A] -> [A ~A] -> [? [A ~A] Int]
tySeatTypesGo       : [A ~A] -> [A ~A] -> [A ~A] -> ?
tySeatType          : [A ~A] -> [A ~A] -> ?
tySeatTypeBr        : [A [A ~A] ~[A ~A]] -> [Int ?]
tyRepeatA           : A -> [? Int]
tyRepeatAGo         : A -> [A ~A] -> ?
tyBinds             : [A ~A] -> [A ~A] -> [? [A ~A] Int]
tyBindsGo           : [A ~A] -> [A ~A] -> [A ~A] -> ?
tyBindAppend        : [A ~A] -> [A ~A] -> [A ~A] -> ?
tyBindAppendBr      : [A [A ~A] ~[A ~A]] -> [A ~A] -> [? [A ~A]]
tyBindPat           : [A ~A] -> [A ~A] -> ?
tyBindElem          : [A ~A] -> [A ~A] -> ?
tyBindElemSub       : [A [A ~A] ~[A ~A]] -> [A ~A] -> ?
tyPins              : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] Int]
tyPinType           : [A ~A] -> A -> [? A]
tyPinTypeGo         : [A ~A] -> A -> ?
tyPinTypeStep       : [A [A ~A] ~[A ~A]] -> [A ~A] -> A -> ?
tyPinTypeVal        : [A ~A] -> ?
tyPinAdd            : A -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinAddGo          : [A ~A] -> A -> [A ~A] -> ?
tyPinAddStep        : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
tyPinMerge          : [A ~A] -> [A ~A] -> ?
tyPinWalk           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinBin            : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinRange          : A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinRangeT         : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinRangeSide      : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinSpeaksChar     : [A ~A] -> [A ~A] -> ?
tyPinSpeaksCharL    : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> ?
tyPinSpeaksCharName : A -> [A ~A] -> Int
tyPinName           : [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinCall           : [A A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [? A] [A ~A] [A ~A] [A ~A]]
tyPinArgs           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinArg            : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinFrom           : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinFromArrow      : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A]]
tyPinFromSeat       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinAddConc        : A -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyArrowTail         : [A ~A] -> [A ~A]
tyArrowTailGo       : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A]
tyPinCmp            : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinKids2          : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinKid1           : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinKids3          : [A [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinItems          : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A]]
tyPinItemsGo        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinRows           : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A]]
tyPinRowsGo         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinRow            : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A]]
tyPinRowB           : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyPinRowP           : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyIsConc            : [A ~A] -> A
tyIsConcVessel      : [A [A ~A] ~[A ~A]] -> A
tyIsConcItems       : [A ~A] -> A
tyEq                : [A ~A] -> [A ~A] -> ?
tyEqItemsOf         : [A [A ~A] ~[A ~A]] -> [A [A ~A] ~[A ~A]] -> [([A ~A] -> A) [A ~A]]
tyEqArrow           : [A [A ~A] [A ~A] ~[A ~A]] -> [A [A ~A] [A ~A] ~[A ~A]] -> A
tyEqItems           : [A ~A] -> [A ~A] -> A
tyEnvEq             : [A ~A] -> [A ~A] -> ?
tyEnvEqStep         : [A [A ~A] ~[A ~A]] -> [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyOf                : [A ~A] -> [A ~A] -> [A ~A] -> ?
tyOfRange           : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyRangeOf           : [A ~A] -> ?
tyOfBin             : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [? ? ?]
tyArith             : A -> [A ~A] -> [A ~A] -> ?
tyArithMix          : A -> [A ~A] -> [A ~A] -> ?
tyArithMixChar      : A -> [A ~A] -> [A ~A] -> [Int Int]
tyArithShift        : A -> [Int Int]
tyArithMixUint      : [A ~A] -> [A ~A] -> [Int Int]
tyOfCmp             : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyCmpChainCode      : A -> Int
tyOfCmpCenter       : [A A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyOfCmpFlat         : A -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyIsOrder           : A -> Int
tyOfCmpUnit         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [([A ~A] -> [A ~A]) ?]
tyOfCmpUnitGo       : [A ~A] -> [A ~A] -> [A ~A]
tyIsUnitForm        : A -> [A ~A] -> [A ~A] -> [([A ~A] -> A -> Int) [A ~A] ?]
tyIsUnitFormU       : A -> [A ~A] -> A -> Int
tyIsUnitFormOne     : A -> Int
tyUnitVal           : [A ~A] -> ?
tyUnitValBr         : [A [A ~A] ~[A ~A]] -> ?
tyUnitValNum        : A -> Int
tyBareLit           : [A ~A] -> ?
tyBareLitBr         : [A [A ~A] ~[A ~A]] -> ?
tyOfAnd             : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyOfOr              : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [? ?]
tyJoin              : [A ~A] -> [A ~A] -> ?
tyJoinGo            : [A ~A] -> [A ~A] -> [Int Int]
tyJoinA             : [A ~A] -> [Int Int]
tyOfCall            : [A A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [A ~A]]
tyApply             : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyApplyStep         : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyApplyArrow        : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A [A ~A]] [A [A ~A]] [A ~A] [A ~A]]
tyApplyArrowGo      : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyArgTypes          : [A ~A] -> [A ~A] -> [A ~A] -> [A [? [A ~A] [A ~A] Int]]
tyArgTypesGo        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyMatch             : [A ~A] -> [A ~A] -> ?
tyMatchGo           : [A ~A] -> [A ~A] -> ?
tyMatchItemsOf      : [A [A ~A] ~[A ~A]] -> [A [A ~A] ~[A ~A]] -> [([A ~A] -> A) [A ~A]]
tyMatchArrow        : [A [A ~A] [A ~A] ~[A ~A]] -> [A [A ~A] [A ~A] ~[A ~A]] -> A
tyMatchA            : [A ~A] -> Int
tyMatchItems        : [A ~A] -> [A ~A] -> A
tyOfGet             : [A [A ~A] A ~A] -> [A ~A] -> [A ~A] -> [? A]
tyGetTy             : [A ~A] -> A -> ?
tyGetVessel         : [A [A ~A] ~[A ~A]] -> A -> [? A]
tyVesselAt          : [A ~A] -> A -> [? A]
tyVesselAtIdx       : [A ~A] -> A -> ?
tyVesselAtStep      : [A ~A] -> [A ~A] -> A -> ?
tyOfSlice           : [A [A ~A] A ~A] -> [A ~A] -> [A ~A] -> [? A]
tySliceTy           : [A ~A] -> A -> ?
tySliceItem         : [A ~A] -> ?
tyOfSliceB          : [A [A ~A] [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tySliceBTy          : [A ~A] -> ?
tyOfBracket         : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyOfItems           : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyMapTypes          : [A ~A] -> [A ~A] -> [A ~A] -> [A [? [A ~A] [A ~A] Int]]
tyMapTypesGo        : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyOfProd            : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyProdTy            : [A ~A] -> ?
tyAnyArrow          : [A ~A] -> ?
tyAnyArrowStep      : [A ~A] -> [A ~A] -> ?
tyOfBlock           : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyHasBranch         : [A ~A] -> ?
tyHasBranchStep     : [A ~A] -> [A ~A] -> ?
tyBlockJoin         : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A] [? [A ~A] [A ~A]]]
tyBlockJoinGo       : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyBlockLast         : [A ~A] -> [A ~A] -> [A ~A] -> ?
tyRowTy             : [A ~A] -> [A ~A] -> [A ~A] -> [? [A ~A] [A ~A]]
tyRowTyB            : [A [A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyRowTyP            : [A [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> ?
tyDefSize           : [[A ~A] [A ~A] ~[A ~A]] -> A
tyDefSizeGo         : [A [A ~A] [A ~A] ~[A ~A]] -> A
tySizeOf            : [A ~A] -> A
tySizeBin           : [A A [A ~A] [A ~A] ~[A ~A]] -> A
tySizeCmp           : [A A [A ~A] [A ~A] ~[A ~A]] -> A
tySizeLogic         : [A [A ~A] [A ~A] ~[A ~A]] -> A
tySizeCall          : [A A [A ~A] ~[A ~A]] -> A
tySizeArgs          : [A ~A] -> A
tySizeGet           : [A [A ~A] A ~A] -> A
tySizeSliceB        : [A [A ~A] [A ~A] [A ~A] ~[A ~A]] -> A
tySizeBracket       : [A [A ~A] ~[A ~A]] -> A
tySizeItems         : [A [A ~A] ~[A ~A]] -> A
tySizeItemsGo       : [A ~A] -> A
tySizeBlock         : [A [A ~A] ~[A ~A]] -> A
tySizeRows          : [A ~A] -> A
tySizeRow           : [A ~A] -> A
tySizeRowB          : [A [A ~A] [A ~A] ~[A ~A]] -> A
tySizeRowP          : [A [A ~A] ~[A ~A]] -> A
tyTxtA              : [Int Int]
tyTxtQ              : [Int Int]
tyTxtLB             : [Int Int]
tyTxtRB             : [Int Int]
tyTxtLP             : [Int Int]
tyTxtRP             : [Int Int]
tyTxtSpace          : [Int Int]
tyTxtInt            : [Int [Int [Int Int]]]
tyTxtChar           : [Int [Int [Int [Int Int]]]]
tyTxtUInt           : [Int [Int [Int [Int Int]]]]
tyTxtRange          : [Int [Int [Int [Int [Int Int]]]]]
tyTxtArrow          : [Int [Int [Int [Int Int]]]]
tyTxtComma          : [Int [Int Int]]
tyColonSpace        : [Int [Int [Int Int]]]
tyMarkInputs        : [Int [Int [Int [Int [Int [Int Int]]]]]]
tyMarkSizes         : [Int [Int [Int [Int [Int Int]]]]]
tyPrint             : [A ~A] -> ?
tyPrintVessel       : ?
tyPrintProd         : ?
tyPrintItems        : [A ~A] -> [? Int]
tyPrintItemsA       : [A ~A] -> [A ~A] -> ?
tyPrintItemAcc      : [A ~A] -> [A ~A] -> ?
tyPrintItemsC       : [A ~A] -> [? Int]
tyPrintItemsCA      : [A ~A] -> [A ~A] -> ?
tyPrintItemAccC     : [A ~A] -> [A ~A] -> ?
tyPrintArrow        : [A [A ~A] [A ~A] ~[A ~A]] -> [A [A ? [Int [Int [Int [Int Int]]]]] ?]
tyNested            : [A ~A] -> ?
tyText              : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> ?
tyTextGo            : [A ~A] -> ?
tyJoinLines         : [A ~A] -> [? [A [A ~A]]]
tyJoinOne           : [A ~A] -> [A ~A] -> ?
tyFinish            : [A ~A] -> ?
tyConsToSeq         : [A ~A] -> [? ?]
tyConsToSeqGo       : [A ~A] -> [A ~A] -> ?
tyAllLines          : [A ~A] -> [A ~A] -> [A ~A] -> [A ~A] -> A -> [? [? [A ~A] [A ~A] A] [? [A ~A] A] [A [A ~A]]]
tyLinesJoin         : [A ~A] -> [A ~A] -> [A ~A] -> A -> ?
tyWidth             : [A ~A] -> [A ~A] -> [A ~A] -> [A [? [A ~A]] [? [A ~A]]]
tyWidthDefs         : [A ~A] -> [A ~A] -> ?
tyWidthIds          : [A ~A] -> [A ~A] -> ?
tyDefLines          : [A ~A] -> [A ~A] -> [A ~A] -> A -> [? [A ~A] [A ~A] A Int]
tyDefLinesGo        : [A ~A] -> [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
tyDefLine           : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A ~A] -> A -> [? [A ~A] A ?]
tyInputLines        : [A ~A] -> [A ~A] -> [A ~A] -> A -> [? [A ~A] [A ~A] A Int]
tyInputLinesGo      : [A ~A] -> [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
tySizeLines         : [A ~A] -> [A ~A] -> A -> [? [A ~A] A Int]
tySizeLinesGo       : [A ~A] -> [A ~A] -> A -> [A ~A] -> ?
tySizeLine          : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> A -> [? [A ~A] A ?]
tyLineName          : A -> [A ~A] -> A -> [A ~A] -> [A [A [A [A [A ~A] A] [? A A]] [Int [Int [Int Int]]]] [A ~A]]
tyPad               : ?
tySpaces            : A -> [? Int]
tySpacesGo          : A -> [A ~A] -> ?
tyDec               : A -> ?
inputs
lexAll              : A
src                 : A
tailC               : A
fst3                : A
snd3                : A
buildSig            : A
parseProgram        : A
push                : A
countC              : A
headC               : A
revCons             : A
headW               : A
refsDef             : A
memI                : A
joinC               : A
len                 : A
convAll             : A
joinW               : A
snoc                : A
maxI                : A
nthC                : A
sizes
lexed               : 3
tokens              : 6
names               : 3
tySig               : 3
tyPp                : 34
tyGood              : 11
tyInIds             : 3
tyInEnv             : 3
tyDEnv0             : 6
tyDEnv              : 6
st                  : 8
tyPpDefs            : 3
tyPpPats            : 3
tyGoodDefs          : 12
tyGoodGo            : 29
tyGoodStep          : 45
tyEntryId           : 5
tyRawDef            : 3
tyMkEnvA            : 7
tyMkEnvGo           : 25
tyDefIdList         : 7
tyDefIdGo           : 21
tyLookup            : 7
tyLookupGo          : 21
tyLookupStep        : 11
tyInputIds          : 12
tyAllRefs           : 7
tyAllRefsGo         : 23
tyInputFilter       : 8
tyInputFilterGo     : 29
tyInputKeep         : 14
tyRevI              : 19
tySolve             : 18
tySolveGo           : 36
tyRound             : 8
tyRoundGo           : 35
tyDefType           : 8
tyDefTypeGo         : 17
tyDefTypePins       : 23
tyBoundIds          : 24
tyFold              : 20
tySeats             : 10
tySeatsGo           : 22
tySeatDesc          : 31
tySeatTypes         : 11
tySeatTypesGo       : 28
tySeatType          : 18
tySeatTypeBr        : 11
tyRepeatA           : 7
tyRepeatAGo         : 20
tyBinds             : 11
tyBindsGo           : 25
tyBindAppend        : 28
tyBindAppendBr      : 7
tyBindPat           : 22
tyBindElem          : 24
tyBindElemSub       : 7
tyPins              : 9
tyPinType           : 7
tyPinTypeGo         : 21
tyPinTypeStep       : 13
tyPinTypeVal        : 12
tyPinAdd            : 16
tyPinAddGo          : 26
tyPinAddStep        : 29
tyPinMerge          : 15
tyPinWalk           : 159
tyPinBin            : 28
tyPinRange          : 18
tyPinRangeT         : 34
tyPinRangeSide      : 17
tyPinSpeaksChar     : 32
tyPinSpeaksCharL    : 7
tyPinSpeaksCharName : 14
tyPinName           : 22
tyPinCall           : 14
tyPinArgs           : 21
tyPinArg            : 32
tyPinFrom           : 15
tyPinFromArrow      : 9
tyPinFromSeat       : 18
tyPinAddConc        : 18
tyArrowTail         : 11
tyArrowTailGo       : 3
tyPinCmp            : 20
tyPinKids2          : 20
tyPinKid1           : 11
tyPinKids3          : 29
tyPinItems          : 9
tyPinItemsGo        : 30
tyPinRows           : 9
tyPinRowsGo         : 28
tyPinRow            : 21
tyPinRowB           : 20
tyPinRowP           : 11
tyIsConc            : 35
tyIsConcVessel      : 5
tyIsConcItems       : 19
tyEq                : 59
tyEqItemsOf         : 7
tyEqArrow           : 15
tyEqItems           : 43
tyEnvEq             : 37
tyEnvEqStep         : 20
tyOf                : 193
tyOfRange           : 12
tyRangeOf           : 21
tyOfBin             : 20
tyArith             : 83
tyArithMix          : 39
tyArithMixChar      : 32
tyArithShift        : 17
tyArithMixUint      : 33
tyOfCmp             : 31
tyCmpChainCode      : 11
tyOfCmpCenter       : 9
tyOfCmpFlat         : 32
tyIsOrder           : 19
tyOfCmpUnit         : 20
tyOfCmpUnitGo       : 21
tyIsUnitForm        : 10
tyIsUnitFormU       : 27
tyIsUnitFormOne     : 11
tyUnitVal           : 22
tyUnitValBr         : 5
tyUnitValNum        : 11
tyBareLit           : 29
tyBareLitBr         : 5
tyOfAnd             : 9
tyOfOr              : 20
tyJoin              : 16
tyJoinGo            : 22
tyJoinA             : 15
tyOfCall            : 18
tyApply             : 13
tyApplyStep         : 35
tyApplyArrow        : 17
tyApplyArrowGo      : 30
tyArgTypes          : 12
tyArgTypesGo        : 30
tyMatch             : 16
tyMatchGo           : 63
tyMatchItemsOf      : 7
tyMatchArrow        : 15
tyMatchA            : 9
tyMatchItems        : 43
tyOfGet             : 14
tyGetTy             : 36
tyGetVessel         : 7
tyVesselAt          : 21
tyVesselAtIdx       : 21
tyVesselAtStep      : 14
tyOfSlice           : 14
tySliceTy           : 30
tySliceItem         : 18
tyOfSliceB          : 12
tySliceBTy          : 21
tyOfBracket         : 9
tyOfItems           : 27
tyMapTypes          : 12
tyMapTypesGo        : 30
tyOfProd            : 12
tyProdTy            : 25
tyAnyArrow          : 17
tyAnyArrowStep      : 11
tyOfBlock           : 20
tyHasBranch         : 17
tyHasBranchStep     : 11
tyBlockJoin         : 21
tyBlockJoinGo       : 32
tyBlockLast         : 27
tyRowTy             : 19
tyRowTyB            : 9
tyRowTyP            : 9
tyDefSize           : 5
tyDefSizeGo         : 17
tySizeOf            : 119
tySizeBin           : 13
tySizeCmp           : 13
tySizeLogic         : 13
tySizeCall          : 8
tySizeArgs          : 22
tySizeGet           : 10
tySizeSliceB        : 18
tySizeBracket       : 8
tySizeItems         : 8
tySizeItemsGo       : 19
tySizeBlock         : 8
tySizeRows          : 20
tySizeRow           : 13
tySizeRowB          : 11
tySizeRowP          : 5
tyTxtA              : 4
tyTxtQ              : 4
tyTxtLB             : 4
tyTxtRB             : 4
tyTxtLP             : 4
tyTxtRP             : 4
tyTxtSpace          : 4
tyTxtInt            : 10
tyTxtChar           : 13
tyTxtUInt           : 13
tyTxtRange          : 16
tyTxtArrow          : 13
tyTxtComma          : 7
tyColonSpace        : 10
tyMarkInputs        : 19
tyMarkSizes         : 16
tyPrint             : 57
tyPrintVessel       : 12
tyPrintProd         : 12
tyPrintItems        : 7
tyPrintItemsA       : 22
tyPrintItemAcc      : 18
tyPrintItemsC       : 7
tyPrintItemsCA      : 22
tyPrintItemAccC     : 18
tyPrintArrow        : 14
tyNested            : 20
tyText              : 23
tyTextGo            : 14
tyJoinLines         : 13
tyJoinOne           : 15
tyFinish            : 14
tyConsToSeq         : 16
tyConsToSeqGo       : 24
tyAllLines          : 32
tyLinesJoin         : 31
tyWidth             : 16
tyWidthDefs         : 32
tyWidthIds          : 30
tyDefLines          : 10
tyDefLinesGo        : 34
tyDefLine           : 22
tyInputLines        : 10
tyInputLinesGo      : 44
tySizeLines         : 9
tySizeLinesGo       : 31
tySizeLine          : 17
tyLineName          : 27
tyPad               : 18
tySpaces            : 7
tySpacesGo          : 17
tyDec               : 27