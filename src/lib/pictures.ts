// The files a picture is built in. No file is wider than its original.

/**
 * Widths for `srcset`: the steps of the list, and the original where it is narrower than
 * the last step. A step within a tenth of the widest file is left out, it would be the same
 * picture twice.
 */
export function steps(image: ImageMetadata, list: number[]): number[] {
  const top = Math.min(list.at(-1)!, image.width);
  return [...list.filter((width) => width < top * 0.9), top];
}

/**
 * Width and height of the file that is `width` wide. An <Image> that gets both uses that
 * step of its `srcset` as its `src`; without them it builds one more file at the original
 * size, which no browser asks for.
 */
export function sized(image: ImageMetadata, width: number): { width: number; height: number } {
  return { width, height: Math.round((width * image.height) / image.width) };
}
