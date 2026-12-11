import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";
import { decodeString } from "micromark-util-decode-string";
import { normalizeIdentifier } from "micromark-util-normalize-identifier";

interface Destination {
  start: number;
  end: number;
  url: string;
}

interface Link {
  image: boolean;
  inline?: boolean;
  identifier?: string;
  destination?: Destination;
}

export function rewriteMarkdownDestinations(
  markdown: string,
  rewrite: (url: string, image: boolean) => string,
) {
  const input = preprocess()(markdown, undefined, true);
  const events = postprocess(parse({ extensions: [gfm()] }).document().write(input));
  const links: Link[] = [];
  const linkStack: Link[] = [];
  const definitions = new Map<string, Destination | undefined>();
  const offset = markdown.startsWith("\uFEFF") ? 1 : 0;
  let definition = "";
  let firstDefinition = false;

  // Read destination positions from the tokenizer so labels, titles and code stay intact.
  for (const [event, token, context] of events) {
    if (token.type === "link" || token.type === "image") {
      if (event === "enter") {
        const link: Link = { image: token.type === "image" };
        links.push(link);
        linkStack.push(link);
      } else {
        linkStack.pop();
      }
    }
    if (event !== "enter") continue;

    const link = linkStack.at(-1);
    switch (token.type) {
      case "resource":
        if (link) link.inline = true;
        break;
      case "labelText":
      case "referenceString":
        if (link) link.identifier = normalizeIdentifier(context.sliceSerialize(token));
        break;
      case "definitionLabelString":
        definition = normalizeIdentifier(context.sliceSerialize(token));
        firstDefinition = !definitions.has(definition);
        if (firstDefinition) definitions.set(definition, undefined);
        break;
      case "resourceDestinationString":
      case "definitionDestinationString": {
        const start = token.start.offset + offset;
        const end = token.end.offset + offset;
        const destination = { start, end, url: decodeString(markdown.slice(start, end)) };
        if (link) link.destination = destination;
        else if (firstDefinition) definitions.set(definition, destination);
        break;
      }
    }
  }

  const replacements = new Map<number, { end: number; value: string }>();
  for (const link of links) {
    const destination = link.inline ? link.destination : definitions.get(link.identifier ?? "");
    if (!destination) continue;
    const value = rewrite(destination.url, link.image);
    if (value !== destination.url) {
      const escaped = value.replace(/\\|[()]|&(?=(?:#(?:[xX][0-9a-fA-F]+|\d+)|[a-zA-Z][a-zA-Z0-9]+);)/gu, "\\$&");
      replacements.set(destination.start, { end: destination.end, value: escaped });
    }
  }

  let result = "";
  let cursor = 0;
  for (const [start, { end, value }] of [...replacements].sort(([left], [right]) => left - right)) {
    result += markdown.slice(cursor, start) + value;
    cursor = end;
  }
  return result + markdown.slice(cursor);
}
