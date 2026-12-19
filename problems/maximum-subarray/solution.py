import sys

data = list(map(int, sys.stdin.read().split()))
n = data[0]
nums = data[1 : 1 + n]
best = cur = nums[0]
for x in nums[1:]:
    cur = max(x, cur + x)
    best = max(best, cur)
print(best)
