import sys

data = list(map(int, sys.stdin.read().split()))
n, target = data[0], data[1]
nums = data[2 : 2 + n]
seen = {}
for idx, x in enumerate(nums):
    need = target - x
    if need in seen:
        print(seen[need], idx)
        break
    seen[x] = idx
