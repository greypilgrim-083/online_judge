import bisect
import sys

data = list(map(int, sys.stdin.read().split()))
n = data[0]
tails = []
for x in data[1 : 1 + n]:
    pos = bisect.bisect_left(tails, x)
    if pos == len(tails):
        tails.append(x)
    else:
        tails[pos] = x
print(len(tails))
