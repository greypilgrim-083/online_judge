def generate(i):
    if i == 0:
        return "1 0\n"
    if i == 1:
        return "4 2\n1 2 5\n3 4 2\n"
    n = 30 if i < 5 else 15000
    m = n * 3
    edges = []
    # Spine path with random weights + random cross edges
    for u in range(1, n):
        if i % 4 != 0 or u < n // 2:
            edges.append(f"{u} {u + 1} {random.randint(1, 100)}")
    while len(edges) < m:
        u = random.randint(1, n)
        v = random.randint(1, n)
        if u != v:
            edges.append(f"{u} {v} {random.randint(0, 10000)}")
    return f"{n} {len(edges)}\n" + "\n".join(edges) + "\n"
