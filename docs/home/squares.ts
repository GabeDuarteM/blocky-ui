export type QueryKind = "allowed" | "cached" | "blocked";

export interface Point {
  x: number;
  y: number;
}

// Jersey 15 at this size has exactly one canvas pixel per pixel of the font.
export const gridFontSize = 27;
export const size = { columns: 96, rows: 18 };
/** How far the mouse reaches, in squares. The canvas has this much room around the logo. */
export const reach = 9;
const fadeTime = 900;

const readSquares = async () => {
  const font = `${gridFontSize}px "Jersey 15"`;
  await document.fonts.load(font);
  const canvas = document.createElement("canvas");
  const [width, height, x, y] = [120, 40, 4, 30];
  Object.assign(canvas, { width, height });
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  context.font = font;
  context.fillText("> BlockyUI", x, y);
  const { data } = context.getImageData(0, 0, width, height);
  const filled = Array.from({ length: width * height }, (_, index) => ({
    column: index % width,
    row: Math.floor(index / width),
    alpha: data[index * 4 + 3] ?? 0,
  })).filter(({ alpha }) => alpha > 128);
  const left = Math.min(...filled.map(({ column }) => column));
  const top = Math.min(...filled.map(({ row }) => row));
  return {
    squares: filled.map(({ column, row }) => ({
      column: column - left,
      row: row - top,
      pushX: 0,
      pushY: 0,
      kind: "allowed" as QueryKind,
      litAt: Number.NEGATIVE_INFINITY,
    })),
    offset: { column: left - x, row: top - y },
  };
};

const readColors = () => {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string) => style.getPropertyValue(name);
  return {
    ink: value("--blume-foreground"),
    allowed: value("--color-allowed"),
    cached: value("--color-cached"),
    blocked: value("--color-blocked"),
  };
};

/** The squares that make up "> BlockyUI", and how they move and light up on the canvas. */
export const createSquares = async (canvas: HTMLCanvasElement) => {
  const context = canvas.getContext("2d");
  const grid = await readSquares();
  if (!(context && grid)) {
    return;
  }
  const { squares, offset } = grid;
  let unit = 0;
  let color = readColors();
  let previous = 0;

  return {
    /** Where the first square sits from the start of the text, in squares. */
    offset,
    resize(squareSize: number) {
      unit = squareSize;
      const width = unit * (size.columns + reach * 2);
      const height = unit * (size.rows + reach * 2);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      canvas.width = Math.round(width * devicePixelRatio);
      canvas.height = Math.round(height * devicePixelRatio);
    },
    updateColors() {
      color = readColors();
    },
    /** Moves the squares near the mouse. Returns whether any square is out of place. */
    push(now: number, pointer: Point | undefined) {
      const box = canvas.getBoundingClientRect();
      const shown = (box.width / canvas.clientWidth) * unit;
      const mouse = pointer && {
        column: (pointer.x - box.left) / shown - reach,
        row: (pointer.y - box.top) / shown - reach,
      };
      const ease = 1 - Math.exp(-Math.min(now - previous, 100) / 110);
      let moved = false;
      for (const square of squares) {
        const awayX = mouse ? square.column - mouse.column : reach;
        const awayY = mouse ? square.row - mouse.row : reach;
        const distance = Math.hypot(awayX, awayY) || 1;
        const force =
          distance < reach ? (1 - distance / reach) ** 2 * reach : 0;
        square.pushX += ((awayX / distance) * force - square.pushX) * ease;
        square.pushY += ((awayY / distance) * force - square.pushY) * ease;
        if (Math.abs(square.pushX) + Math.abs(square.pushY) < 0.02) {
          square.pushX = 0;
          square.pushY = 0;
        } else {
          moved = true;
        }
      }
      return moved;
    },
    /** Draws the lit squares, or everything. Returns whether any square is still fading. */
    paint(now: number, everything: boolean) {
      const pixels = unit * devicePixelRatio;
      let fading = false;
      previous = now;
      if (everything) {
        context.clearRect(0, 0, canvas.width, canvas.height);
      }
      for (const square of squares) {
        if (!everything && square.litAt === Number.NEGATIVE_INFINITY) {
          continue;
        }
        // Rounding both edges keeps gaps from showing between the squares.
        const column = reach + square.column + square.pushX;
        const row = reach + square.row + square.pushY;
        const x = Math.round(column * pixels);
        const y = Math.round(row * pixels);
        const width = Math.round((column + 1) * pixels) - x;
        const height = Math.round((row + 1) * pixels) - y;
        context.fillStyle = color.ink;
        context.fillRect(x, y, width, height);
        const light = 1 - (now - square.litAt) / fadeTime;
        if (light > 0) {
          fading = true;
          context.globalAlpha = light;
          context.fillStyle = color[square.kind];
          context.fillRect(x, y, width, height);
          context.globalAlpha = 1;
        } else {
          square.litAt = Number.NEGATIVE_INFINITY;
        }
      }
      return fading;
    },
    pick: () => squares[Math.floor(Math.random() * squares.length)],
    /** Lights up a square and the ones around it. */
    light({ column, row }: { column: number; row: number }, kind: QueryKind) {
      const litAt = performance.now();
      for (const square of squares) {
        if (
          Math.abs(square.column - column) < 2 &&
          Math.abs(square.row - row) < 2
        ) {
          Object.assign(square, { litAt, kind });
        }
      }
    },
  };
};
