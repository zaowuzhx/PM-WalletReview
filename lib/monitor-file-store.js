import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(root, "..", "data", "monitor.json");

function empty() {
  return { tasks: [], results: {}, positions: {} };
}

function read() {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      tasks: Array.isArray(data.tasks) ? data.tasks : [],
      results: data.results && typeof data.results === "object" ? data.results : {},
      positions: data.positions && typeof data.positions === "object" ? data.positions : {},
    };
  } catch {
    return empty();
  }
}

function write(data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

export function createFileStore() {
  return {
    async listTasks() {
      return read().tasks;
    },
    async getTask(id) {
      return read().tasks.find((task) => task.id === id) || null;
    },
    async saveTask(task) {
      const data = read();
      const index = data.tasks.findIndex((item) => item.id === task.id);
      if (index >= 0) data.tasks[index] = task;
      else data.tasks.unshift(task);
      write(data);
      return task;
    },
    async deleteTask(id) {
      const data = read();
      data.tasks = data.tasks.filter((task) => task.id !== id);
      delete data.results[id];
      delete data.positions[id];
      write(data);
    },
    async getResult(id) {
      return read().results[id] || null;
    },
    async saveResult(id, result) {
      const data = read();
      data.results[id] = result;
      write(data);
    },
    async getPositions(id) {
      const list = read().positions[id];
      return Array.isArray(list) ? list : [];
    },
    async savePositions(id, positions) {
      const data = read();
      data.positions[id] = Array.isArray(positions) ? positions : [];
      write(data);
    },
  };
}
