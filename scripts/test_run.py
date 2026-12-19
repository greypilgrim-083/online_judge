"""End-to-end test for POST /run and GET /run/{run_id}/stream."""
import json
import os
import httpx

API_BASE = os.getenv("API_BASE", "http://127.0.0.1:8000")
USER_ID = "00000000-0000-0000-0000-000000000001"
PROBLEM_ID = "00000000-0000-0000-0000-000000000101"


def run_and_stream(client: httpx.Client, payload: dict) -> dict:
    r = client.post(f"{API_BASE}/run", headers={"X-User-Id": USER_ID}, json=payload)
    r.raise_for_status()
    run_id = r.json()["run_id"]
    last = {}
    with client.stream("GET", f"{API_BASE}/run/{run_id}/stream", timeout=30.0) as resp:
        resp.raise_for_status()
        for line in resp.iter_lines():
            if line.startswith("data: "):
                last = json.loads(line[6:])
                print("  [SSE]", last)
                if last.get("status") == "COMPLETED":
                    break
    return last


def main() -> None:
    ac_code = "a, b = map(int, input().split())\nprint(a + b)\n"
    wa_code = "a, b = map(int, input().split())\nprint(a - b)\n"
    tle_code = "while True:\n    pass\n"

    with httpx.Client() as client:
        # 1. Custom cases AC (compared against author's reference solution)
        print("1. /run custom_cases AC:")
        res1 = run_and_stream(client, {
            "problem_id": PROBLEM_ID,
            "language": "python3",
            "source_code": ac_code,
            "custom_cases": ["3 4\n", "100 200\n"],
        })
        assert res1["verdict"] == "AC" and len(res1["results"]) == 2, res1
        assert res1["results"][0]["expected"].strip() == "7", res1

        # 2. Custom cases WA
        print("2. /run custom_cases WA:")
        res2 = run_and_stream(client, {
            "problem_id": PROBLEM_ID,
            "language": "python3",
            "source_code": wa_code,
            "custom_cases": ["3 4\n"],
        })
        assert res2["verdict"] == "WA", res2
        assert res2["results"][0]["expected"].strip() == "7"
        assert res2["results"][0]["stdout"].strip() == "-1"

        # 3. Custom case TLE
        print("3. /run custom_cases TLE:")
        res3 = run_and_stream(client, {
            "problem_id": PROBLEM_ID,
            "language": "python3",
            "source_code": tle_code,
            "custom_cases": ["3 4\n"],
        })
        assert res3["verdict"] == "TLE", res3

        # 4. Default sample cases (no custom_input/custom_cases)
        print("4. /run default sample_cases:")
        res4 = run_and_stream(client, {
            "problem_id": PROBLEM_ID,
            "language": "python3",
            "source_code": ac_code,
        })
        assert res4["verdict"] == "AC", res4

        print("\nALL /run E2E CHECKS PASSED!")


if __name__ == "__main__":
    main()
