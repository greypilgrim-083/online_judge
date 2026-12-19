def generate(i):
    if i == 0:
        return "5\n5 4 3 2 1\n"
    if i == 1:
        return "5\n1 2 3 4 5\n"
    n = 30 if i < 5 else 25000
    arr = [random.randint(-10**5, 10**5) for _ in range(n)]
    return f"{n}\n" + " ".join(map(str, arr)) + "\n"
