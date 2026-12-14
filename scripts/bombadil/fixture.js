export const domains = ["example.test", "news.example.test", "blocked.test"];

export const queries = [
  "one.example.test",
  "two.example.test",
  "three.example.test",
  ...Array.from({ length: 27 }, (_, index) => {
    if (index % 2 === 0) {
      return "example.test";
    }
    return index % 3 === 0 ? "blocked.test" : "news.example.test";
  }),
  "news.example.test",
];

export const liveQueries = ["qa.internal.net", "auto.internal.net"];
