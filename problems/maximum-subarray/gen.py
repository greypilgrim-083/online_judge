def generate(i):
    if i == 0:
        return "1\n-1000000000\n"
    if i == 1:
        return "5\n-10 -3 -7 -2 -8\n"
    n = 50 if i < 5 else 50000
    arr = [random.randint(-10**6, 10**6) for _ in range(n)]
    return f"{n}\n" + " ".join(map(str, arr)) + "\n"
