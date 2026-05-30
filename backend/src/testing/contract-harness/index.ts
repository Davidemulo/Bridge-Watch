// Contract Harness Utilities
export interface Scenario {
  name: string;
  description: string;
  setup(): Promise<void>;
  reset(): Promise<void>;
  run(): Promise<any>;
}

export class Harness {
  private scenarios: Scenario[] = [];

  addScenario(s: Scenario) {
    this.scenarios.push(s);
  }

  async runAll() {
    const results = [];
    for (const s of this.scenarios) {
      await s.setup();
      await s.reset();
      const r = await s.run();
      results.push({ name: s.name, result: r });
    }
    return results;
  }
}
