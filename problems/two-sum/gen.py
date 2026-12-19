def generate(i):
    if i == 0:
        return "2 0\n-5 5\n"
    n = 10 if i < 4 else (500 if i < 7 else 20000)
    vals = [random.randint(-10**6, 10**6) for _ in range(n)]
    # Ensure unique solution by keeping values well-spaced + planting a unique pair
    base = [k * 100003 + random.randint(1, 50) for k in range(n)]
    random.shuffle(base)
    p, q = sorted(random.sample(range(n), 2))
    target = base[p] + base[q]
    # Re-verify uniqueness
    seen = {}
    hits = 0
    for idx, v in enumerate(base):
        if (target - v) in seen:
            hits += 1
        seen[v] = idx
    if hits != 1:
        base = [k * 200003 for k in range(n)]
        p, q = 0, n - 1
        target = base[p] + base[q]
    return f"{n} {target}\n" + " ".join(map(str, base)) + "\n"
