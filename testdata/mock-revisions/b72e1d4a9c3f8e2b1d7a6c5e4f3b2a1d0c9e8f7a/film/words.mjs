const line = (text, start, step = 0.32) =>
  text.split(" ").map((word, index) => [word, +(start + index * step).toFixed(2), +(start + (index + 1) * step).toFixed(2)]);

export const WORDS = [
  ...line("Meet the expense assistant.", 1.2),
  ...line("Install it in one click.", 9),
  ...line("Ask it to file the lunch receipt.", 17),
  ...line("Copilot fills in the expense form", 22.4),
  ...line("and picks the right category.", 25.6),
  ...line("Change the defaults in settings.", 31),
  ...line("Try it today.", 40),
];
