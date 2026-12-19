isNameStart : A -> A
isNameChar  : A -> A
isDigit     : A -> A
noTab       : Int
convAll     : [A ~A] -> ?
convGo      : [A ~A] -> ?
convBlock   : [A ~A] -> [A ~A] -> ?
convJoin    : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A] -> [A [A ~A] ?]
take32      : [A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A A ~A] -> [[A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A [A Int]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]] [A ~A] Int]
cbFwd       : [A ~A] -> [A ~A] -> ?
lexAll      : [A ~A] -> [[A [A ~A]] [A ~A] Int]
lexFrom     : [A ~A] -> [A ~A] -> [[A [A ~A]] [A ~A] Int]
lexFinish   : [[A ~A] [A ~A] ~[A ~A]] -> [[A [A ~A]] [A ~A] Int]
bkEmpty     : [? Int]
bkEmptyGo   : A -> [A ~A] -> ?
bkNil       : Int
bkOf        : [A ~A] -> [? Int [? Int]]
bkOfGo      : [A ~A] -> A -> [A ~A] -> ?
bkPut       : [[A ~A] [A ~A] ~[A ~A]] -> A -> [A ~A] -> ?
findBk      : [A ~A] -> [A ~A] -> ?
findBkGo    : [[A ~A] [A ~A] ~[A ~A]] -> A -> [A ~A] -> ?
findBkIn    : [A ~A] -> [A ~A] -> ?
findBkInGo  : A -> [A ~A] -> [A ~A] -> ?
bkEq        : [A [A ~A] ~[A ~A]] -> [A ~A] -> A
lexGo       : [[A ~A] [A ~A] [A ~A] [A ~A]] -> ?
lexDisp     : [[A ~A] [A ~A] [A ~A] [A ~A]] -> A -> ?
lexNl       : [[A ~A] [A ~A] [A ~A] A [A ~A]] -> ?
lexStr      : [[A ~A] [A ~A] [A ~A] A [A ~A]] -> ?
lexStrDone  : [[A ~A] [A ~A] [A ~A] A [A ~A]] -> ?
lexStrEmit  : [[A ~A] [A ~A] [A ~A] A [A ~A]] -> A -> ?
lexNum      : [[A ~A] [A ~A] [A ~A] A [A ~A]] -> ?
lexZero     : [[A ~A] [A ~A] [A ~A] [A ~A]] -> ?
hexVal      : A -> A
digVal      : A -> A -> A
lexU        : [[A ~A] [A ~A] [A ~A] A A [A ~A]] -> ?
lexW        : [[A ~A] [A ~A] [A ~A] A A A A A [A ~A]] -> ?
wHi         : A -> A -> A -> A -> A
wLo         : A -> A -> A -> A
lexName     : [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A]] -> ?
lexEmit     : [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A]] -> [? ?]
lexEmitGo   : [[A ~A] [A ~A] [A ~A] [A ~A] [A ~A]] -> A -> ?
inputs
push        : A
joinW       : A
revCons     : A
len         : A
tailC       : A
headW       : A
headC       : A
eqCons      : A
snocI       : A
countC      : A
snoc        : A
sizes
isNameStart : 27
isNameChar  : 15
isDigit     : 11
noTab       : 9
convAll     : 5
convGo      : 27
convBlock   : 18
convJoin    : 10
take32      : 103
cbFwd       : 28
lexAll      : 29
lexFrom     : 27
lexFinish   : 9
bkEmpty     : 5
bkEmptyGo   : 17
bkNil       : 9
bkOf        : 8
bkOfGo      : 42
bkPut       : 25
findBk      : 18
findBkGo    : 20
findBkIn    : 20
findBkInGo  : 14
bkEq        : 11
lexGo       : 24
lexDisp     : 242
lexNl       : 40
lexStr      : 45
lexStrDone  : 30
lexStrEmit  : 61
lexNum      : 60
lexZero     : 86
hexVal      : 33
digVal      : 19
lexU        : 109
lexW        : 131
wHi         : 17
wLo         : 10
lexName     : 47
lexEmit     : 17
lexEmitGo   : 61