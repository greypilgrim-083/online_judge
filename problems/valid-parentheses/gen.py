def generate(i):
    if i == 0:
        return "(\n"
    if i == 1:
        return "((()))\n"
    pairs = [("(", ")"), ("[", "]"), ("{", "}")]
    n = 20 if i < 5 else 20000
    if i % 2 == 0:
        # Valid balanced string
        out, st = [], []
        for _ in range(n // 2):
            if st and random.random() < 0.4:
                out.append(st.pop())
            else:
                o, c = random.choice(pairs)
                out.append(o)
                st.append(c)
        while st:
            out.append(st.pop())
        return "".join(out) + "\n"
    # Possibly invalid random string
    chars = "()[]{}"
    s = [random.choice(chars) for _ in range(n)]
    return "".join(s) + "\n"
