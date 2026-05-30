import http from "k6/http";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";

const data = new SharedArray("some data", function () {
  return [
    { asset: "BTC", id: "1" },
    { asset: "ETH", id: "2" },
  ];
});

export const options = {
  scenarios: {
    baseline: {
      executor: "constant-vus",
      vus: 5,
      duration: "30s",
      exec: "baseline_scenario",
    },
    burst: {
      executor: "per-vu-iterations",
      vus: 50,
      iterations: 10,
      maxDuration: "1m",
      exec: "burst_scenario",
      startTime: "30s",
    },
    sustained: {
      executor: "ramping-vus",
      startVUs: 10,
      stages: [
        { duration: "1m", target: 50 },
        { duration: "2m", target: 50 },
        { duration: "1m", target: 10 },
      ],
      exec: "sustained_load_scenario",
      startTime: "90s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"], // http errors should be less than 1%
    "http_req_duration{scenario:baseline}": ["p(95)<200"], // 95% of requests should be below 200ms
    "http_req_duration{scenario:burst}": ["p(95)<500"],
    "http_req_duration{scenario:sustained}": ["p(95)<300"],
  },
};

export function baseline_scenario() {
  const res = http.get("http://localhost:8080/health");
  check(res, { "status was 200": (r) => r.status == 200 });
  sleep(1);
}

export function burst_scenario() {
  const randomAsset = data[Math.floor(Math.random() * data.length)];
  const res = http.get(`http://localhost:8080/assets/${randomAsset.id}`);
  check(res, { "status was 200": (r) => r.status == 200 });
  sleep(0.5);
}

export function sustained_load_scenario() {
  const res = http.post("http://localhost:8080/alerts", JSON.stringify({ level: "critical", message: "load test" }), {
    headers: { "Content-Type": "application/json" },
  });
  check(res, { "status was 201": (r) => r.status == 201 });
  sleep(1);
}
