import type { ProjectBlock, ProjectModel, ProjectWord } from '../services/project-sync.service';

/** Anything that remembers the speech model that produced it, by identity id. */
export interface Attributed {
  model?: string;
}

/** Project form: a models list, with words and blocks pointing into it by index. */
export function packModels<W extends Attributed, B extends Attributed>(
  words: readonly W[],
  blocks: readonly B[],
  known: Readonly<Record<string, ProjectModel>>,
): {
  models: ProjectModel[];
  word: (w: W) => Pick<ProjectWord, 'model'>;
  block: (b: B) => Pick<ProjectBlock, 'model'>;
} {
  const models: ProjectModel[] = [];
  const index = new Map<string, number>();
  for (const item of [...blocks, ...words]) {
    const id = item.model;
    if (id && !index.has(id) && known[id]) {
      index.set(id, models.length);
      models.push(known[id]);
    }
  }
  const ref = (item: Attributed) => {
    const i = item.model ? index.get(item.model) : undefined;
    return i === undefined ? {} : { model: i };
  };
  return { models, word: ref, block: ref };
}

/** Identity id for a project index, or undefined for data saved without one. */
export function unpackModel(
  models: readonly ProjectModel[] | undefined,
  index: number | undefined,
): string | undefined {
  return index === undefined ? undefined : models?.[index]?.id;
}

/** Catalog keys of the models that produced the completed blocks, in first-use order. */
export function blockModelKeys(
  blocks: readonly Attributed[],
  known: Readonly<Record<string, ProjectModel>>,
): string[] {
  const keys: string[] = [];
  for (const b of blocks) {
    const key = b.model ? known[b.model]?.key : undefined;
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}
