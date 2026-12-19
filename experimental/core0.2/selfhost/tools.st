len        : [A ~A] -> ?
lenGo      : [A ~A] -> A -> ?
lenGo64    : [A ~A] -> A -> ?
lenGo1     : [A ~A] -> A -> ?
eqCons     : [A ~A] -> [A ~A] -> ?
uleb       : A -> ?
sleb       : A -> ?
slebDone   : A -> Int
slebLast   : A -> A
slebLow    : A -> A
slebRest   : A -> A
repB       : A -> A -> [A ~A] -> ?
push       : [A ~A] -> A -> [[A ~A] A]
cat        : [A ~A] -> [A ~A] -> [[A ~A] [A ~A]]
headC      : [[A ~A] [A ~A] ~[A ~A]] -> [A ~A]
tailC      : [A [A ~A] ~[A ~A]] -> ?
headW      : [A [A ~A] ~[A ~A]] -> A
fst3       : [[A ~A] [A ~A] ~[A ~A]] -> ?
snd3       : [[A ~A] [A ~A] ~[A ~A]] -> ?
trd3       : [[A ~A] [A ~A] [A ~A] ~[A ~A]] -> ?
findGo     : [A ~A] -> [A ~A] -> A -> ?
find       : [A ~A] -> [A ~A] -> ?
countC     : [A ~A] -> ?
cntFst     : [A ~A] -> A
countCGo   : [A ~A] -> A -> ?
appendC    : [A ~A] -> [A ~A] -> ?
joinW      : [A ~A] -> [A ~A] -> ?
revCons    : [A ~A] -> [? Int]
revJoin    : [A ~A] -> [A ~A] -> ?
revBlock   : [A ~A] -> A -> [? A Int]
revBlockGo : [A ~A] -> A -> [A ~A] -> ?
joinC      : [A ~A] -> [A ~A] -> ?
dropC      : [A ~A] -> A -> ?
snoc       : [A ~A] -> [A ~A] -> ?
snocI      : [A ~A] -> A -> ?
appendI    : [A ~A] -> A -> ?
joinList   : [A ~A] -> [A ~A] -> ?
nthC       : [A ~A] -> A -> ?
memI       : [A ~A] -> A -> ?
memIStep   : [A ~A] -> A -> ?
maxI       : A -> A -> A
sizes
len        : 75
lenGo      : 21
lenGo64    : 21
lenGo1     : 29
eqCons     : 40
uleb       : 30
sleb       : 33
slebDone   : 18
slebLast   : 9
slebLow    : 10
slebRest   : 11
repB       : 21
push       : 6
cat        : 5
headC      : 3
tailC      : 16
headW      : 3
fst3       : 16
snd3       : 16
trd3       : 16
findGo     : 57
find       : 9
countC     : 10
cntFst     : 3
countCGo   : 20
appendC    : 30
joinW      : 19
revCons    : 7
revJoin    : 26
revBlock   : 8
revBlockGo : 28
joinC      : 19
dropC      : 21
snoc       : 14
snocI      : 14
appendI    : 30
joinList   : 22
nthC       : 19
memI       : 11
memIStep   : 17
maxI       : 7