// The MIF engine: pure functions with no Obsidian dependency, so they run
// under vitest and can be swapped for a mif-rs WASM build behind the same
// surface. Everything Obsidian-specific lives outside
// src/engine.

export {
  scalarText,
  CONTEXT_URL,
  FRONTMATTER_ORDER,
  FrontmatterError,
  RESERVED_FILENAMES,
  jsonLdToMd,
  mdToJsonLd,
  normalize,
  orderedFrontmatter,
  parseMarkdown,
  projectionConflicts,
  roundtripDrift,
  serializeMarkdown,
  type Frontmatter,
  type JsonLd,
  type Namespaces,
} from "./convert";
export { CONFIG_SCHEMA_ID, MIF_SCHEMA_ID, validateAgainst, validateBundleConfig, validateJsonLd, type SchemaIssue } from "./validate";
export { dumpYaml, loadYaml, pythonIsoTimestamp } from "./yaml11";
export { analyze, ambiguities, detectRewrites, BASE_TYPES, isoSeconds, L2_FIELDS, levelOf, type Analysis, type AnalyzeOptions, type Diagnostic, type Fix, type Level, type Severity } from "./analyze";
export { conceptPath, titledConceptPath, newConceptText, promoteToConcept, slugify, supersedingConceptText, type BaseType, type NewConcept, type Promotion } from "./concept";
export { toLf, updateFrontmatter, WriteError } from "./writer";
export {
  addRelationship,
  adoptMirror,
  bodyRelationships,
  buildRegistry,
  CORE_TYPES,
  frontmatterRelationships,
  incomingLabel,
  kebab,
  malformedMirrorLines,
  mirrorDrift,
  linkTarget,
  pathOutside,
  relativeTarget,
  removeRelationship,
  resolveTarget,
  retarget,
  syncMirror,
  updateRelationship,
  type RelationshipInput,
  type Registry,
  type RelType,
} from "./relationships";
export { buildIndex, bundleDiagnostics, titleForTarget, titleOf, toBundleConcept, type BundleConcept, type BundleIndex, type Edge,
  styledTarget,
  targetStyle,
  type TargetStyle,
} from "./bundle";
export { legacySigns, migrateConcept, migratedPath, type LegacySigns } from "./migrate";
export {
  chainTraits,
  composeTraits,
  discover,
  loadedOntologyText,
  ontologyScopeText,
  parseOntology,
  resolveChain,
  selectOntologies,
  visibleTypes,
  type ComposedType,
  type Corpus,
  type DiscoveryHit,
  type EntityTypeDef,
  type LoadedOntology,
  type OntologyDef,
  type OntologyReason,
  type OntologySelection,
  type OntologySelectionInput,
  type RelationshipDecl,
} from "./ontology";
export { valueProblem } from "./attribute-schema";
export { baseTypeOfRoot, inNamespace, plainNamespace } from "./namespace";
export { attributeDefinition, ontologyIdOf, OntologyRules, problemSeverity, rulesOf, visibleNamespaces, type OntologyCode, type OntologyProblem } from "./ontology-rules";
export {
  bundleProblemText, checkBundleOntologies, checkConceptRelationships, describedEntity, entityClaim, entityFileFault, entityTypeToken, isConceptFile, linkedBundle, linkedBundleEntries, linkedTarget,
  type BundleOntologyReport, type BundleProblem, type EntityClaim, type LinkedBundle, type LinkedBundleEntry, type LinkedTarget,
} from "./ontology-check";
export { CORE_ENTITY_TYPES, entityReference, entitySlug, entityUrn, parseEntityFile, referencedEntities, renderEntityFile, ENTITY_URN, type EntityRecord } from "./entities";
export { LATEST_ONTOLOGY_VERSION, newOntologyReference, semanticDiagnostics, usefulSuggestions, type SemanticContext, type SemanticReport } from "./semantics";
export { applyEdit, checkInput, FORM_KEYS, SECTIONS, topLevelModel, type Checked, type FieldKind, type FieldModel } from "./form";
export { DEFAULT_THRESHOLDS, durationMs, freshness, LOCAL_ACCESS_FIELD, parseTime, temporalDiagnostics, toIsoDuration, urgency, type Freshness, type FreshnessState, type LocalAccess, type Thresholds } from "./temporal";
export {
  ACCESS_FILE, ACCESS_THROTTLE_MS, accessCleanLines, accessFields, accessKey, foldAccess, laterOf, parseAccess, recordAccess, serializeAccess, stripAccessFields,
  type AccessCleanResult, type AccessCleanRow, type AccessEntry, type AccessLog, type Stripped,
} from "./access";
export {
  isRetrievalKey, ONTOLOGY_SCOPES, overrideRetrieval, PROCESS_BLOCK, resolveRetrieval, RETRIEVAL_BLOCK, RETRIEVAL_DEFAULTS, RETRIEVAL_KEY_NAMES, RETRIEVAL_KEYS, retrievalLine, retrievalValueProblem, retrievalValueText, retrievalWriteLines,
  VAULT_BLOCK, VAULT_BLOCK_KEYS, vaultBlockOf, vaultOverride, writeRetrievalBlock,
  type BundleSetting, type OntologyScope, type OverriddenRetrieval, type RetrievalOverrides, type VaultOverride,
  type ResolvedSetting, type RetrievalKey, type RetrievalKeySpec, type RetrievalProblem, type RetrievalResolution, type RetrievalSource, type RetrievalValue, type RetrievalValues,
  type RetrievalWrite,
} from "./retrieval-settings";
export {
  adoptCitations, authorText, bodyCitations, citationAuthors, citationDiagnostics, citationMirrorDiagnostics, CITATION_ROLES, CITATION_TYPES,
  hasCitationSection, moveNoteToBody, syncCitations, type BodyCitation,
} from "./citations";
export { compress, compressionDiagnostics, compressionState, contentLines, decompress, type CompressionState } from "./compression";
export { provenanceDiagnostics, SOURCE_TYPES, TRUST_LEVELS, trustOf, vocabularyLabel } from "./provenance";
export { applyTextFix, VAULT_TRANSFORMS } from "./fixes";
export { exportPath, serializeJsonLd, staleExports } from "./export";
export {
  conceptHash, coverage, embeddingReference, idFromUrn, MIN_CLI_VERSION, pairKey, parseIngest, parseIngestBatch, parseMatches, parseProblem, parsePrune, parseScored,
  parseStats, parseVersion, passageLine, relationshipGaps, snippet, versionAtLeast,
  type Coverage, type CoverageState, type EmbeddingInfo, type GapPair, type IngestResult, type Ledger, type LedgerEntry, type Match, type Problem, type ScoredId, type StoreStats,
} from "./cli";
export {
  blockCleanLines, DEFAULT_LEDGER, DEFAULT_STORE, embeddingBlockState, emptyRegistry, INDEX_FILE, ledgerDigest, ledgerNameFor, modelMismatch, modelSlug, modelText, parseRegistry, recordedModel,
  sameModel, serializeRegistry, snapshot, storeNameFor, updatedRecord, validStoreName, verificationLines,
  type BlockCleanResult, type BlockCleanRow, type BlockCounts, type BlockState, type IndexRecord, type IndexRegistry, type IndexSnapshot, type IndexUpdate, type IndexVerification, type ModelCheck,
} from "./index-registry";
export {
  changesBetween, currentVersion, FETCH_CAP, FETCH_FACTOR, fillPage, foldHits, isHistory, MAX_SUPERSEDED_NOTES, memoSource, standingOf, SUPERSEDED_EXCERPT, supersededExcerpt, validityOf, validityText,
  type Change, type ChangeInput, type ConceptValidity, type Fetched, type FilledPage, type Folded, type RankedHit, type Standing, type ValidRow, type ValiditySource,
} from "./validity";
export {
  compareEvaluations, comparisonMarkdown, DEFAULT_K, evaluationMarkdown, MAX_K, normalizeExact, parseQuestionSet, parseRun, questionProblemText, QUESTIONS_FILE, QUESTIONS_TEMPLATE, runEvaluation, runFileName,
  RUNS_DIR, scoreQuestion, serializeRun, summarize,
  type EvalComparison, type EvalHeader, type EvalHit, type EvalMetric, type EvalQuestion, type EvalRun, type EvalSearch, type EvalSummary, type Flip, type QuestionProblem, type QuestionResult, type QuestionSet,
  type RunOptions, type RunOutcome, type SummaryDelta,
} from "./evaluation";
export {
  BM25_B, BM25_K1, buildKeywordIndex, CONTEXT_FIELDS, CONTEXT_LINE_MAX, CONTEXT_RELATIONSHIPS, CONTEXT_TAGS, contextLine, EXPAND_HITS, EXPAND_NEIGHBOURS, EXPAND_TEXT, expandRows, FIELD_WEIGHTS, fuseRanks,
  KEYWORD_PASSAGE, keywordPassage, keywordRank, openingText, RRF_K, tokenize, typeRank,
  type ExpansionSource, type Fused, type KeywordDoc, type KeywordHit, type KeywordIndex, type KeywordPassage, type Related, type RelatedDirection, type RelatedEdge, type RelatedTitle,
} from "./retrieve";
export {
  branchNote, hasProcessSettings, mermaidText, PROCESS_EXAMPLE, processesOf, processLegend, processMarkdown, processMermaid, processModel, processPaths, processSettings, recordName, unusedNames,
  type ElementRole, type OutwardLink, type ProcessElement, type ProcessLink, type ProcessModel, type ProcessNames, type ProcessSettings,
} from "./process-diagram";
export { graphOf, layout, radialLayout, typeCounts, type Graph, type GraphEdge, type GraphNode } from "./graph";
export {
  ACTION_TABS,
  COMMAND_ACTIONS,
  actionsInTab,
  byUse,
  findActions,
  findConcepts,
  pressed,
  typeActions,
  useScore,
  type Action,
  type ActionTab,
  type ActionUses,
  type ConceptRef,
} from "./actions";
export {
  COSINE_DECIMALS, roundedFor, decided, DECISION_FOR, editRelationships, filterGaps, GAP_BATCH, HISTORY_TYPES, parseDecisions, serializeDecisions, symmetricTypes,
  type Changes, type DecisionEntry, type Decisions, type GapDecision, type GapFacts, type GapFilter, type GapKind, type GapRow, type RelationshipOp,
} from "./gaps";
export {
  anyEnds, buildProfile, chainSchema, declaredLink, ontologySize, profileOntologyId, PROFILE_VERSION, supertypes, typedOptions, UNTYPED,
  type ChainSchema, type OntologyProfile, type ProfileGap, type ProfileHistoryPoint, type ProfileInput, type ProfileScope, type ProfileStated,
} from "./ontologyProfile";
export {
  conceptsBase, conditionExpression, describeConditions, digest, distinctValues, fieldExpression, isNestedValue, matchConditions, modelFromValue,
  nestedFields, nestedValues, NESTED_KEYS, OPERATOR_LABELS, operatorsFor, searchBase, TOP_FIELDS,
  type Condition, type EntityAttributes, type LeafKind, type NestedField, type Operator,
} from "./nested";
export type { BaseScope } from "./nested";
export {
  checkClaims, citationMismatches, ClaimChecker, CLAIM_PROBLEM_TEXT, contentStems, dependentLines, lineFigures, LinkResolver, proseLines, removedLines, statedRelationship,
  type ClaimProblem, type ClaimProblemKind, type ClaimReport, type DependentLine, type StatedRelationship, type UnverifiableLine,
} from "./claims";
export {
  edgeOrder, firstChain, neighbourhood, searchChains, shortestChains, walkEdges,
  type ChainOptions, type Chains, type ChainSearch, type ChainStep, type NeighbourEdge, type NeighbourNode, type Neighbourhood, type NeighbourOptions, type WalkEdge, type WalkOptions, type WalkRow, type WalkSource,
} from "./traverse";
export {
  codesIn, editDistance, matchNames, NAME_KIND_WEIGHT, NAME_MIN_SCORE, NAME_WORD_LIKENESS, normalizeName, squashCode, wordLikeness,
  type NameCandidate, type NameHow, type NameKind, type NameMatch, type NameSource,
} from "./names";
export {
  oneLineMeaning, orderRelationshipTypes, RELATIONSHIP_ARG_TEXT_MAX, RELATIONSHIP_ENDS, RELATIONSHIP_MEANING_MAX, RELATIONSHIP_TEXT_MAX, relationshipTypesOf, relationshipTypesText, relationshipTypeText,
  type RelationshipTypeInfo,
} from "./relationship-text";
