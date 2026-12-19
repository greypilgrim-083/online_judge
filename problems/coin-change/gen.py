def generate(i):
    if i == 0:
        return "2 0\n1 5\n"
    if i == 1:
        return "2 7\n2 4\n"
    n = random.randint(3, 12)
    amt = 100 if i < 5 else 8000
    coins = sorted(random.sample(range(1, 200), n))
    return f"{n} {amt}\n" + " ".join(map(str, coins)) + "\n"
