import sys

data = list(map(int, sys.stdin.read().split()))
n, amount = data[0], data[1]
coins = data[2 : 2 + n]
INF = amount + 1
dp = [INF] * (amount + 1)
dp[0] = 0
for c in coins:
    for a in range(c, amount + 1):
        if dp[a - c] + 1 < dp[a]:
            dp[a] = dp[a - c] + 1
print(dp[amount] if dp[amount] <= amount else -1)
