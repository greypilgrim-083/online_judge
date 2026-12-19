import heapq
import sys

it = iter(map(int, sys.stdin.buffer.read().split()))
n = next(it)
m = next(it)
adj = [[] for _ in range(n + 1)]
for _ in range(m):
    u = next(it)
    v = next(it)
    w = next(it)
    adj[u].append((v, w))

INF = 10**18
dist = [INF] * (n + 1)
dist[1] = 0
pq = [(0, 1)]
while pq:
    d, u = heapq.heappop(pq)
    if d != dist[u]:
        continue
    if u == n:
        break
    for v, w in adj[u]:
        nd = d + w
        if nd < dist[v]:
            dist[v] = nd
            heapq.heappush(pq, (nd, v))

print(dist[n] if dist[n] < INF else -1)
