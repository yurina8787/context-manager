import { extractEntitiesFromMarkdown, extractWikiLinks } from "./markdown.js";
import {
  type AtlasDiagnostic,
  type AtlasEdge,
  type BacklinkEntry,
  type ContextAtlas,
  type ContextDocument,
  type DocumentId,
  type DocumentWarning,
  type EntityDefinition,
  type PositionedEntity,
  isDocumentId,
} from "./types.js";

const NODE_WIDTH = 228;
const PADDING_X = 44;
const PADDING_Y = 44;
const COL_GAP = 108;
const ROW_GAP = 34;
const MIN_CANVAS_WIDTH = 680;
const MIN_CANVAS_HEIGHT = 400;

export function buildContextAtlas(
  documents: readonly ContextDocument[],
  warnings: readonly DocumentWarning[] = [],
): ContextAtlas {
  const sortedDocs = [...documents].sort((left, right) => compareStrings(left.id, right.id));
  const docById = new Map<DocumentId, ContextDocument>(sortedDocs.map((doc) => [doc.id, doc]));
  const diagnostics: AtlasDiagnostic[] = [];

  for (const warning of warnings) {
    diagnostics.push({
      kind: warning.kind,
      severity: warning.kind === "invalid_document" ? "error" : "warning",
      file: warning.file,
      message: warning.message,
    });
  }

  const rawEntities: EntityDefinition[] = [];
  const entityByName = new Map<string, EntityDefinition>();
  const wikiLinksByDoc = new Map<DocumentId, readonly string[]>();

  for (const doc of sortedDocs) {
    wikiLinksByDoc.set(doc.id, extractWikiLinks(doc.body));
    const extracted = extractEntitiesFromMarkdown(doc.body, doc.id);
    for (const issue of extracted.issues) {
      diagnostics.push({
        kind: "invalid_document",
        severity: "warning",
        docId: doc.id,
        file: `${doc.id}.md`,
        message: `ER block validation issue at ${issue.path}: ${issue.message}`,
      });
    }
    for (const entity of extracted.entities) {
      const existing = entityByName.get(entity.name);
      if (existing !== undefined) {
        diagnostics.push({
          kind: "invalid_document",
          severity: "warning",
          docId: doc.id,
          file: `${doc.id}.md`,
          target: entity.name,
          message: `Duplicate ER entity "${entity.name}" (already defined in "${existing.docId}").`,
        });
        continue;
      }
      entityByName.set(entity.name, entity);
      rawEntities.push(entity);
    }
  }

  const backlinkMaps = new Map<DocumentId, Map<string, BacklinkEntry>>();
  for (const doc of sortedDocs) {
    backlinkMaps.set(doc.id, new Map());
  }

  const addBacklink = (targetDocId: DocumentId, entry: BacklinkEntry): void => {
    if (entry.sourceDocId === targetDocId) {
      return;
    }
    const bucket = backlinkMaps.get(targetDocId);
    if (bucket === undefined) {
      return;
    }
    const dedupeKey = `${entry.sourceDocId}|${entry.reason}|${entry.detail}`;
    if (!bucket.has(dedupeKey)) {
      bucket.set(dedupeKey, entry);
    }
  };

  const docsWithValidOutgoingWikiLink = new Set<DocumentId>();
  const docsWithValidIncomingWikiLink = new Set<DocumentId>();

  for (const doc of sortedDocs) {
    const links = wikiLinksByDoc.get(doc.id) ?? [];
    for (const target of links) {
      if (isDocumentId(target) && docById.has(target)) {
        if (target !== doc.id) {
          docsWithValidOutgoingWikiLink.add(doc.id);
          docsWithValidIncomingWikiLink.add(target);
          addBacklink(target, {
            sourceDocId: doc.id,
            sourceTitle: doc.title,
            reason: "wiki_link",
            detail: `[[${target}]]`,
          });
        }
      } else {
        diagnostics.push({
          kind: "broken_wiki_link",
          severity: "warning",
          docId: doc.id,
          file: `${doc.id}.md`,
          target,
          message: `Document "${doc.id}" links to missing document "[[${target}]]".`,
        });
      }
    }
  }

  const edges: AtlasEdge[] = [];
  const connectedDocIdSet = new Set<DocumentId>();
  const reportedBrokenTargets = new Set<string>();

  for (const entity of rawEntities) {
    connectedDocIdSet.add(entity.docId);
    const sourceDoc = docById.get(entity.docId);

    for (let relIndex = 0; relIndex < entity.relations.length; relIndex += 1) {
      const relation = entity.relations[relIndex];
      if (relation === undefined) {
        continue;
      }
      const targetEntity = entityByName.get(relation.to);
      const broken = targetEntity === undefined;
      edges.push({
        id: `${entity.name}->${relation.to}:${relIndex}`,
        from: entity.name,
        to: relation.to,
        label: relation.label,
        ...(relation.cardinality !== undefined ? { cardinality: relation.cardinality } : {}),
        broken,
        fromDocId: entity.docId,
        ...(targetEntity !== undefined ? { toDocId: targetEntity.docId } : {}),
      });
      if (broken) {
        const key = `${entity.name}|${relation.to}`;
        reportedBrokenTargets.add(key);
        diagnostics.push({
          kind: "broken_relation",
          severity: "error",
          docId: entity.docId,
          file: `${entity.docId}.md`,
          target: relation.to,
          message: `ER entity "${entity.name}" references missing entity "${relation.to}" (${relation.label}).`,
        });
      } else {
        connectedDocIdSet.add(targetEntity.docId);
        if (sourceDoc !== undefined) {
          addBacklink(targetEntity.docId, {
            sourceDocId: sourceDoc.id,
            sourceTitle: sourceDoc.title,
            reason: "er_relation",
            detail: `${entity.name} —(${relation.label})→ ${targetEntity.name}`,
          });
        }
      }
    }

    for (const field of entity.fields) {
      if (field.references === undefined) {
        continue;
      }
      const refEntityName = field.references.split(".")[0]?.trim() ?? "";
      if (refEntityName === "") {
        continue;
      }
      const targetEntity = entityByName.get(refEntityName);
      if (targetEntity === undefined) {
        const key = `${entity.name}|${refEntityName}`;
        if (!reportedBrokenTargets.has(key)) {
          reportedBrokenTargets.add(key);
          diagnostics.push({
            kind: "broken_relation",
            severity: "error",
            docId: entity.docId,
            file: `${entity.docId}.md`,
            target: refEntityName,
            message: `Field "${entity.name}.${field.name}" references missing entity "${refEntityName}".`,
          });
        }
      } else {
        connectedDocIdSet.add(targetEntity.docId);
        if (sourceDoc !== undefined) {
          addBacklink(targetEntity.docId, {
            sourceDocId: sourceDoc.id,
            sourceTitle: sourceDoc.title,
            reason: "er_relation",
            detail: `${entity.name}.${field.name} → ${field.references}`,
          });
        }
      }
    }
  }

  if (sortedDocs.length > 1) {
    for (const doc of sortedDocs) {
      const hasConnection =
        connectedDocIdSet.has(doc.id) ||
        docsWithValidOutgoingWikiLink.has(doc.id) ||
        docsWithValidIncomingWikiLink.has(doc.id);
      if (!hasConnection) {
        diagnostics.push({
          kind: "orphan_document",
          severity: "warning",
          docId: doc.id,
          file: `${doc.id}.md`,
          message: `Document "${doc.title}" (${doc.id}) has no wiki links or ER entities.`,
        });
      }
    }
  }

  const backlinksByDoc: Record<string, readonly BacklinkEntry[]> = {};
  for (const doc of sortedDocs) {
    const entries = [...(backlinkMaps.get(doc.id)?.values() ?? [])].sort(
      (left, right) =>
        compareStrings(left.sourceDocId, right.sourceDocId) ||
        compareStrings(left.reason, right.reason) ||
        compareStrings(left.detail, right.detail),
    );
    backlinksByDoc[doc.id] = entries;
  }

  const connectedDocIds = [...connectedDocIdSet].sort(compareStrings);
  const { entities, canvas } = layoutEntities(rawEntities, edges);

  diagnostics.sort(compareDiagnostics);

  return {
    entities,
    edges,
    backlinksByDoc,
    connectedDocIds,
    diagnostics,
    canvas,
  };
}

function estimateNodeHeight(entity: EntityDefinition): number {
  const headerHeight = 46;
  const summaryHeight = entity.summary !== undefined ? 18 : 0;
  const visibleFields = Math.min(entity.fields.length, 4);
  const fieldRowsHeight = visibleFields * 24;
  const overflowHeight = entity.fields.length > 4 ? 20 : 0;
  const padding = 16;
  return Math.max(88, headerHeight + summaryHeight + fieldRowsHeight + overflowHeight + padding);
}

function layoutEntities(
  rawEntities: readonly EntityDefinition[],
  edges: readonly AtlasEdge[],
): { entities: readonly PositionedEntity[]; canvas: { readonly width: number; readonly height: number } } {
  if (rawEntities.length === 0) {
    return {
      entities: [],
      canvas: { width: MIN_CANVAS_WIDTH, height: MIN_CANVAS_HEIGHT },
    };
  }

  const sortedEntities = [...rawEntities].sort((left, right) => compareStrings(left.name, right.name));
  const entityNames = new Set(sortedEntities.map((entity) => entity.name));
  const outgoing = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const entity of sortedEntities) {
    outgoing.set(entity.name, []);
    inDegree.set(entity.name, 0);
  }

  for (const edge of edges) {
    if (edge.broken || edge.from === edge.to || !entityNames.has(edge.from) || !entityNames.has(edge.to)) {
      continue;
    }
    const list = outgoing.get(edge.from);
    if (list !== undefined && !list.includes(edge.to)) {
      list.push(edge.to);
      inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
    }
  }
  for (const list of outgoing.values()) {
    list.sort(compareStrings);
  }

  // Classify back-edges with deterministic DFS so cyclic graphs still layer cleanly without oscillation.
  const state = new Map<string, "visiting" | "done">();
  const dagEdges: Array<{ from: string; to: string }> = [];
  const visit = (node: string): void => {
    state.set(node, "visiting");
    for (const next of outgoing.get(node) ?? []) {
      const nextState = state.get(next);
      if (nextState === "visiting") {
        continue;
      }
      dagEdges.push({ from: node, to: next });
      if (nextState === undefined) {
        visit(next);
      }
    }
    state.set(node, "done");
  };

  const roots = sortedEntities
    .filter((entity) => (inDegree.get(entity.name) ?? 0) === 0)
    .map((entity) => entity.name);
  for (const root of roots) {
    if (!state.has(root)) {
      visit(root);
    }
  }
  for (const entity of sortedEntities) {
    if (!state.has(entity.name)) {
      visit(entity.name);
    }
  }

  const layerByName = new Map<string, number>();
  for (const entity of sortedEntities) {
    layerByName.set(entity.name, 0);
  }
  const maxIterations = Math.max(1, sortedEntities.length);
  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    let changed = false;
    for (const edge of dagEdges) {
      const fromLayer = layerByName.get(edge.from) ?? 0;
      const toLayer = layerByName.get(edge.to) ?? 0;
      if (toLayer < fromLayer + 1) {
        layerByName.set(edge.to, fromLayer + 1);
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }

  const columns = new Map<number, EntityDefinition[]>();
  for (const entity of sortedEntities) {
    const layer = layerByName.get(entity.name) ?? 0;
    const bucket = columns.get(layer) ?? [];
    bucket.push(entity);
    columns.set(layer, bucket);
  }

  const orderedLayers = [...columns.keys()].sort((a, b) => a - b);
  const incomingDag = new Map<string, string[]>();
  for (const edge of dagEdges) {
    const list = incomingDag.get(edge.to) ?? [];
    list.push(edge.from);
    incomingDag.set(edge.to, list);
  }

  const rowOrderByName = new Map<string, number>();
  for (const layer of orderedLayers) {
    const bucket = columns.get(layer) ?? [];
    if (layer > 0) {
      bucket.sort((left, right) => {
        const leftParents = incomingDag.get(left.name) ?? [];
        const rightParents = incomingDag.get(right.name) ?? [];
        const leftAvg =
          leftParents.length === 0
            ? Number.POSITIVE_INFINITY
            : leftParents.reduce((sum, name) => sum + (rowOrderByName.get(name) ?? 0), 0) / leftParents.length;
        const rightAvg =
          rightParents.length === 0
            ? Number.POSITIVE_INFINITY
            : rightParents.reduce((sum, name) => sum + (rowOrderByName.get(name) ?? 0), 0) / rightParents.length;
        return leftAvg - rightAvg || compareStrings(left.name, right.name);
      });
    } else {
      bucket.sort((left, right) => compareStrings(left.name, right.name));
    }
    for (let index = 0; index < bucket.length; index += 1) {
      const entity = bucket[index];
      if (entity !== undefined) {
        rowOrderByName.set(entity.name, index);
      }
    }
  }

  const columnHeights = new Map<number, number>();
  let maxColumnHeight = 0;
  for (const layer of orderedLayers) {
    const bucket = columns.get(layer) ?? [];
    const totalHeight =
      bucket.reduce((sum, entity) => sum + estimateNodeHeight(entity), 0) +
      Math.max(0, bucket.length - 1) * ROW_GAP;
    columnHeights.set(layer, totalHeight);
    if (totalHeight > maxColumnHeight) {
      maxColumnHeight = totalHeight;
    }
  }

  const positioned: PositionedEntity[] = [];
  let maxRight = 0;
  let maxBottom = 0;

  for (const layer of orderedLayers) {
    const bucket = columns.get(layer) ?? [];
    const columnHeight = columnHeights.get(layer) ?? 0;
    const x = PADDING_X + layer * (NODE_WIDTH + COL_GAP);
    let y = PADDING_Y + Math.round((maxColumnHeight - columnHeight) / 2);

    for (const entity of bucket) {
      const height = estimateNodeHeight(entity);
      positioned.push({
        ...entity,
        x,
        y,
        width: NODE_WIDTH,
        height,
        layer,
      });
      maxRight = Math.max(maxRight, x + NODE_WIDTH);
      maxBottom = Math.max(maxBottom, y + height);
      y += height + ROW_GAP;
    }
  }

  return {
    entities: positioned,
    canvas: {
      width: Math.max(MIN_CANVAS_WIDTH, maxRight + PADDING_X),
      height: Math.max(MIN_CANVAS_HEIGHT, maxBottom + PADDING_Y),
    },
  };
}

function compareDiagnostics(left: AtlasDiagnostic, right: AtlasDiagnostic): number {
  const severityRank = (severity: AtlasDiagnostic["severity"]): number => (severity === "error" ? 0 : 1);
  return (
    severityRank(left.severity) - severityRank(right.severity) ||
    compareStrings(left.kind, right.kind) ||
    compareStrings(left.docId ?? "", right.docId ?? "") ||
    compareStrings(left.file ?? "", right.file ?? "") ||
    compareStrings(left.target ?? "", right.target ?? "") ||
    compareStrings(left.message, right.message)
  );
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
