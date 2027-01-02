import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HistoricMapPane, type HistoricMapInteractionMode } from "./components/HistoricMapPane";
import { AiReviewFindings } from "./components/AiReviewFindings";
import { LandmarkSuggestions } from "./components/LandmarkSuggestions";
import {
  ManualRevisionImport,
  type ManualRevisionApply,
  type ManualRevisionCandidate
} from "./components/ManualRevisionImport";
import { ModernMapPane } from "./components/ModernMapPane";
import { PointDataDownload } from "./components/PointDataDownload";
import { PointDataDialog } from "./components/PointDataDialog";
import { DisplayedAlignmentControl } from "./components/DisplayedAlignmentControl";
import { PrivateReviewLauncher } from "./components/PrivateReviewLauncher";
import { QaPanel } from "./components/QaPanel";
import { ResearchFinding } from "./components/ResearchFinding";
import { SelectedPointControls } from "./components/SelectedPointControls";
import { landmarkSuggestionsFor } from "./data/landmarkSuggestions";
import { demoProject } from "./data/demoProject";
import type {
  ControlPointRole,
  GeoreferenceProject,
  GroundControlPoint,
  HistoricPixel,
  MapCoordinate
} from "./domain/types";
import { analyzeGeoreference } from "./lib/georeference";
import type { AffineTransform } from "./lib/georeference";
import { historicOverlayCorners } from "./lib/historicOverlay";
import { resolveComparisonPointDrop } from "./lib/comparisonPointDrop";
import { moveControlPoint } from "./lib/controlPointMoves";
import {
  removeControlPoint,
  restoreControlPoint,
  type RemovedControlPoint
} from "./lib/controlPointRemoval";
import { calculateResidualVectors } from "./lib/residualVectors";
import { applyPiecewiseWarp } from "./lib/piecewiseWarp";
import { warpOverlayLayout } from "./lib/warpOverlay";
import { readReviewSubmissionFile } from "./lib/githubReviewStorage";
import { readReviewToken } from "./lib/githubReview";
import { readRevisionImage } from "./lib/revisionImage";
import { hasSubmittedWarp, restoreSubmittedWarp } from "./lib/restoreSubmittedWarp";
import {
  currentWorkingWarp,
  isDraftPreviewVisible,
  piecewiseQaAnalysis,
  type WorkingWarp
} from "./lib/warpViewState";
import {
  removeSuggestionPin,
  setSuggestionPinLink,
  validateSuggestionPins,
  type SuggestionPin
} from "./lib/suggestionPins";
import { revisionContextMatches, type ManualRevisionContext } from "./lib/manualRevisionImport";
import type { HistoricOverlayStyle } from "./lib/overlayTransparency";
import type { RoadCandidateCapture } from "./lib/roadCandidateCapture";
import type { RevisionFinding } from "./lib/reviewRevision";
import type { ReviewerFinding } from "./lib/reviewerFindings";
import { pruneRoadCaptureState, storeRoadCapture } from "./lib/roadCaptureState";
import {
  findingAcknowledgementKey,
  hydrateFindingProgress,
  writeFindingAcknowledgements
} from "./lib/findingAcknowledgements";
import {
  getIssueContext,
  localMapIdFromFileName,
  mapManifestUrl,
  parseMapIntake,
  projectFromLocalReview,
  projectFromMapIntake
} from "./lib/mapIntake";

type PointMove = { id: string; side: "historic" | "modern" };

function availableReviewStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export default function App() {
  const initialIssueContext = useMemo(() => getIssueContext(window.location.search), []);
  const [activeProject, setActiveProject] = useState<GeoreferenceProject>(demoProject);
  const [requestedMapId, setRequestedMapId] = useState(initialIssueContext.mapId);
  const [mapLoadRevision, setMapLoadRevision] = useState(0);
  const [activeIssueNumber, setActiveIssueNumber] = useState(initialIssueContext.issueNumber);
  const [localReviewActive, setLocalReviewActive] = useState(false);
  const [localImageUrl, setLocalImageUrl] = useState<string>();
  const [pinnedImage, setPinnedImage] = useState<{
    projectId: string;
    sourceUrl: string;
    url: string;
  }>();
  const [showLauncher, setShowLauncher] = useState(!initialIssueContext.mapId);
  const [mapLoadState, setMapLoadState] = useState<"demo" | "loading" | "ready" | "error">(
    initialIssueContext.mapId ? "loading" : "demo"
  );
  const [controlPoints, setControlPoints] = useState<GroundControlPoint[]>(() =>
    readStoredControlPoints(demoProject)
  );
  const [hydratedProjectId, setHydratedProjectId] = useState(demoProject.id);
  const [pendingHistoricPoint, setPendingHistoricPoint] = useState<HistoricPixel>();
  const [movingPoint, setMovingPoint] = useState<PointMove>();
  const [approvalInProgress, setApprovalInProgress] = useState(false);
  const [selectedEditId, setSelectedEditId] = useState<string>();
  const [removePointMode, setRemovePointMode] = useState(false);
  const removePointModeRef = useRef(false);
  const [removedPoint, setRemovedPoint] = useState<RemovedControlPoint>();
  const [suggestionPins, setSuggestionPins] = useState<SuggestionPin[]>([]);
  const [roadCaptureState, setRoadCaptureState] = useState<{
    context: string;
    captures: RoadCandidateCapture[];
  }>({ context: "", captures: [] });
  const [aiFindingState, setAiFindingState] = useState<{
    context: string;
    revisionSha256: string;
    findings: RevisionFinding[];
    reviewerFindings: ReviewerFinding[];
    reviewerWarning?: string;
    draftWarning?: string;
  }>();
  const [findingProgress, setFindingProgress] = useState<{
    scope: string;
    completed: string[];
    persistent: boolean;
  }>({ scope: "", completed: [], persistent: false });
  const [findingFocus, setFindingFocus] = useState<{
    context: string;
    finding: RevisionFinding;
    sequence: number;
  }>();
  const [editingSuggestion, setEditingSuggestion] = useState<SuggestionPin>();
  const [workspaceView, setWorkspaceView] = useState<"side-by-side" | "overlay">("overlay");
  const [suggestionListTarget, setSuggestionListTarget] = useState<HTMLElement | null>(null);
  const aiFindingMenuRef = useRef<HTMLDetailsElement>(null);
  const mapSuggestionMenuRef = useRef<HTMLDetailsElement>(null);
  const reviewerPinMenuRef = useRef<HTMLDetailsElement>(null);
  const [candidatePreview, setCandidatePreview] = useState<ManualRevisionCandidate>();
  const [workingWarp, setWorkingWarp] = useState<WorkingWarp>();
  const [showAffineBaseline, setShowAffineBaseline] = useState(false);
  const [savedWarpLoad, setSavedWarpLoad] = useState<{
    key: string;
    state: "checking" | "ready" | "blocked" | "acknowledged";
  }>();
  const [savedWarpRetry, setSavedWarpRetry] = useState(0);
  const [showCandidate, setShowCandidate] = useState(false);
  const [candidateImage, setCandidateImage] = useState<{
    candidate: ManualRevisionCandidate;
    url: string;
  }>();
  const [hydratedSuggestionKey, setHydratedSuggestionKey] = useState("");
  const [comparisonDragSide, setComparisonDragSide] = useState<PointMove["side"]>("modern");
  const [nextPointRole, setNextPointRole] = useState<ControlPointRole>("fit");
  const [historicInteractionMode, setHistoricInteractionMode] =
    useState<HistoricMapInteractionMode>("navigate");
  const [overlayOpacity, setOverlayOpacity] = useState(0.9);
  const [overlayStyle, setOverlayStyle] = useState<HistoricOverlayStyle>("ink");
  const [notice, setNotice] = useState(
    "Move around the historic map, or select Place to add a paired control point."
  );

  // Pin verified bytes separately: replacing activeProject would rehydrate and
  // erase current point edits. Revoke each owned object URL on replacement.
  useEffect(
    () => () => {
      if (pinnedImage) URL.revokeObjectURL(pinnedImage.url);
    },
    [pinnedImage]
  );
  // The proposed overlay uses the exact image bytes verified by the importer.
  useEffect(() => {
    if (!candidatePreview) return;
    const url = URL.createObjectURL(candidatePreview.image);
    setCandidateImage({ candidate: candidatePreview, url });
    return () => URL.revokeObjectURL(url);
  }, [candidatePreview]);
  const displayProject = useMemo(() => {
    if (
      !pinnedImage ||
      pinnedImage.projectId !== activeProject.id ||
      pinnedImage.sourceUrl !== activeProject.historicMap.rawImageUrl
    )
      return activeProject;
    return {
      ...activeProject,
      historicMap: { ...activeProject.historicMap, rawImageUrl: pinnedImage.url }
    };
  }, [activeProject, pinnedImage]);

  // Keep captures across map-view changes, but never reuse them for a different
  // source map or a point that has moved since its candidates were collected.
  const roadCaptureContext = JSON.stringify([
    activeProject.id,
    activeProject.historicMap.rawImageUrl,
    activeProject.historicMap.widthPx,
    activeProject.historicMap.heightPx,
    activeIssueNumber
  ]);
  const roadCaptureCurrent = useRef({
    context: roadCaptureContext,
    mapId: activeProject.id,
    points: controlPoints
  });
  roadCaptureCurrent.current = {
    context: roadCaptureContext,
    mapId: activeProject.id,
    points: controlPoints
  };
  useLayoutEffect(() => {
    setRoadCaptureState((previous) =>
      pruneRoadCaptureState(previous, roadCaptureContext, controlPoints)
    );
  }, [roadCaptureContext, controlPoints]);
  useLayoutEffect(() => {
    setAiFindingState((previous) =>
      previous && previous.context !== roadCaptureContext ? undefined : previous
    );
  }, [roadCaptureContext]);
  const aiFindings = aiFindingState?.context === roadCaptureContext ? aiFindingState.findings : [];
  const reviewerFindings =
    aiFindingState?.context === roadCaptureContext ? aiFindingState.reviewerFindings : [];
  const reviewerWarning =
    aiFindingState?.context === roadCaptureContext ? aiFindingState.reviewerWarning : undefined;
  const draftWarning =
    aiFindingState?.context === roadCaptureContext ? aiFindingState.draftWarning : undefined;
  const progressKey =
    aiFindingState?.context === roadCaptureContext
      ? findingAcknowledgementKey(
          import.meta.env.VITE_GITHUB_REPOSITORY ?? "",
          activeProject.id,
          activeIssueNumber,
          aiFindingState.revisionSha256
        )
      : "";
  // A locally selected image has no durable repository identity. Its
  // checkmarks stay in memory for this session, scoped to its object URL.
  const progressScope = localReviewActive
    ? JSON.stringify([progressKey, activeProject.historicMap.rawImageUrl])
    : progressKey;
  const canPersistProgress = Boolean(progressKey && activeIssueNumber && !localReviewActive);
  useLayoutEffect(() => {
    const storage = canPersistProgress ? availableReviewStorage() : undefined;
    setFindingProgress((previous) =>
      hydrateFindingProgress(previous, progressScope, progressKey, storage)
    );
  }, [canPersistProgress, progressKey, progressScope]);
  const completedFindingIds =
    findingProgress.scope === progressScope ? findingProgress.completed : [];
  function setFindingCompleted(findingId: string, completed: boolean) {
    if (!progressKey || findingProgress.scope !== progressScope) return;
    const next = completed
      ? [...new Set([...findingProgress.completed, findingId])]
      : findingProgress.completed.filter((id) => id !== findingId);
    const saved = canPersistProgress
      ? writeFindingAcknowledgements(availableReviewStorage(), progressKey, next)
      : false;
    setFindingProgress({ scope: progressScope, completed: next, persistent: saved });
  }
  function clearFindingProgress() {
    if (!progressKey || findingProgress.scope !== progressScope) return;
    const saved = canPersistProgress
      ? writeFindingAcknowledgements(availableReviewStorage(), progressKey, [])
      : false;
    setFindingProgress({ scope: progressScope, completed: [], persistent: saved });
  }
  const comparisonFindingFocus =
    findingFocus?.context === roadCaptureContext &&
    [...aiFindings, ...reviewerFindings].some((finding) => finding.id === findingFocus.finding.id)
      ? findingFocus
      : undefined;
  function selectAiFinding(finding: RevisionFinding) {
    setFindingFocus((previous) => ({
      context: roadCaptureContext,
      finding,
      sequence: (previous?.sequence ?? 0) + 1
    }));
  }
  // Async review loads must still match the map and points visible now.
  const revisionContextNow = {
    context: {
      projectId: activeProject.id,
      imageUrl: displayProject.historicMap.rawImageUrl,
      widthPx: activeProject.historicMap.widthPx,
      heightPx: activeProject.historicMap.heightPx,
      issueNumber: activeIssueNumber,
      pointSnapshot: JSON.stringify(controlPoints)
    },
    roadCaptureContext,
    disabled:
      mapLoadState !== "ready" ||
      hydratedProjectId !== activeProject.id ||
      Boolean(pendingHistoricPoint || movingPoint || editingSuggestion || removePointMode)
  };
  const revisionCurrent = useRef(revisionContextNow);
  revisionCurrent.current = revisionContextNow;
  const handleRoadCandidateCapture = useCallback(
    (capture: RoadCandidateCapture, sourceContext: string) => {
      setRoadCaptureState((previous) => {
        const current = roadCaptureCurrent.current;
        return storeRoadCapture(
          previous,
          current.context,
          current.mapId,
          current.points,
          capture,
          sourceContext
        );
      });
    },
    []
  );
  const roadCandidateCaptures = useMemo(() => {
    if (roadCaptureState.context !== roadCaptureContext) return [];
    return roadCaptureState.captures.filter((capture) =>
      controlPoints.some(
        (point) =>
          point.id === capture.pointId &&
          point.modernLocation.longitude === capture.longitude &&
          point.modernLocation.latitude === capture.latitude
      )
    );
  }, [controlPoints, roadCaptureContext, roadCaptureState]);

  useEffect(() => {
    if (!requestedMapId) {
      return undefined;
    }

    let cancelled = false;
    const mapId = requestedMapId;
    setMapLoadState("loading");
    fetch(mapManifestUrl(mapId))
      .then((response) => {
        if (!response.ok) {
          throw new Error("Map intake manifest could not be loaded.");
        }
        return response.json();
      })
      .then((document) => {
        if (cancelled) {
          return;
        }
        const project = projectFromMapIntake(parseMapIntake(document));
        setActiveProject(project);
        setLocalReviewActive(false);
        setMapLoadState("ready");
        setNotice(
          "Loaded map " + project.id + ". Pair landmarks and review the provisional overlay."
        );
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setMapLoadState("error");
        setNotice(
          "The requested map intake record could not be loaded. Check that maps/inbox/" +
            mapId +
            "/map.json exists on the deployed site, or open a local review copy instead."
        );
      });

    return () => {
      cancelled = true;
    };
  }, [requestedMapId, mapLoadRevision]);

  useEffect(() => {
    return () => {
      if (localImageUrl) {
        URL.revokeObjectURL(localImageUrl);
      }
    };
  }, [localImageUrl]);

  useEffect(() => {
    setControlPoints(
      localReviewActive
        ? cloneControlPoints(activeProject.controlPoints)
        : readStoredControlPoints(activeProject)
    );
    setHydratedProjectId(activeProject.id);
    setPendingHistoricPoint(undefined);
    setMovingPoint(undefined);
    setSelectedEditId(undefined);
    setWorkspaceView("overlay");
    setShowCandidate(false);
    setCandidatePreview(undefined);
    setWorkingWarp(undefined);
    setShowAffineBaseline(false);
  }, [activeProject, localReviewActive]);

  const suggestionKey = suggestionStorageKey(activeProject, activeIssueNumber);
  const suggestionIdentity =
    suggestionKey +
    ":" +
    activeProject.historicMap.widthPx +
    "x" +
    activeProject.historicMap.heightPx +
    (localReviewActive ? ":local:" + activeProject.historicMap.rawImageUrl : ":repository");
  const reviewRepository = import.meta.env.VITE_GITHUB_REPOSITORY as string | undefined;
  const savedWarpKey = JSON.stringify([
    reviewRepository,
    activeProject.id,
    activeIssueNumber,
    activeProject.historicMap.rawImageUrl,
    activeProject.historicMap.widthPx,
    activeProject.historicMap.heightPx
  ]);
  const checkSavedWarp = Boolean(
    reviewRepository &&
    activeIssueNumber &&
    !localReviewActive &&
    mapLoadState === "ready" &&
    hydratedProjectId === activeProject.id
  );
  const savedWarpPending =
    checkSavedWarp && (savedWarpLoad?.key !== savedWarpKey || savedWarpLoad.state === "checking");
  const savedWarpBlocked =
    checkSavedWarp && savedWarpLoad?.key === savedWarpKey && savedWarpLoad.state === "blocked";
  const savedWarpContext = useRef({ key: savedWarpKey, snapshot: "", editing: false });
  savedWarpContext.current = {
    key: savedWarpKey,
    snapshot: JSON.stringify(controlPoints),
    editing: Boolean(pendingHistoricPoint || movingPoint || editingSuggestion || removePointMode)
  };

  // Restore the current submitted draft only after verifying its image, map,
  // Issue and point set. Never overwrite local edits made while loading.
  useEffect(() => {
    if (!checkSavedWarp || !reviewRepository || !activeIssueNumber) return;
    let cancelled = false;
    const key = savedWarpKey;
    const points = controlPoints;
    const snapshot = JSON.stringify(points);
    const project = activeProject;
    const issueNumber = activeIssueNumber;
    setSavedWarpLoad({ key, state: "checking" });
    const stillCurrent = () =>
      !cancelled &&
      savedWarpContext.current.key === key &&
      savedWarpContext.current.snapshot === snapshot &&
      !savedWarpContext.current.editing;
    async function restore() {
      let token: string | undefined;
      try {
        token = readReviewToken(window.localStorage);
      } catch {
        /* public repositories may be read anonymously */
      }
      const file = await readReviewSubmissionFile({
        repository: reviewRepository!,
        mapId: project.id,
        issueNumber,
        token
      });
      if (!file) return;
      const source: unknown = JSON.parse(file.text);
      if (!hasSubmittedWarp(source)) return;
      if (!window.crypto?.subtle) throw new Error("Review checksums are unavailable.");
      const [image, sourceDigest] = await Promise.all([
        readRevisionImage(project.historicMap.rawImageUrl, window.location.href, {
          width: project.historicMap.widthPx,
          height: project.historicMap.heightPx
        }),
        window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.text))
      ]);
      const sourceSha256 = Array.from(new Uint8Array(sourceDigest), (byte) =>
        byte.toString(16).padStart(2, "0")
      ).join("");
      const result = restoreSubmittedWarp({
        source,
        sourceSha256,
        imageSha256: image.sha256,
        project,
        issueNumber,
        currentPoints: points
      });
      if (!result) return;
      if (!stillCurrent())
        throw new Error("The map or points changed while the saved warp was loading.");
      const url = URL.createObjectURL(image.image);
      setPinnedImage({ projectId: project.id, sourceUrl: project.historicMap.rawImageUrl, url });
      if (points.length === 0) setControlPoints(result.points);
      setWorkingWarp({
        warp: result.warp,
        imageSha256: result.imageSha256,
        context: suggestionIdentity,
        pointSnapshot: JSON.stringify(result.points)
      });
      setNotice(
        "Restored the submitted local-warp draft and verified its image and points. Review its independent checks before approval."
      );
    }
    void restore().then(
      () => {
        if (!cancelled) setSavedWarpLoad({ key, state: "ready" });
      },
      () => {
        if (!cancelled) setSavedWarpLoad({ key, state: "blocked" });
      }
    );
    return () => {
      cancelled = true;
    };
    // Read once per map/Issue or explicit retry. Point edits are checked via
    // savedWarpContext, rather than restarting the request and overwriting them.
  }, [checkSavedWarp, reviewRepository, savedWarpKey, savedWarpRetry]);
  useEffect(() => {
    removePointModeRef.current = false;
    setRemovePointMode(false);
    setRemovedPoint(undefined);
  }, [suggestionIdentity]);
  useEffect(() => {
    if (!removePointMode) return;
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      removePointModeRef.current = false;
      setRemovePointMode(false);
      setNotice("Point removal cancelled. No points were removed.");
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [removePointMode]);
  useEffect(() => {
    if (!editingSuggestion) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [editingSuggestion]);
  useEffect(() => {
    let pins: SuggestionPin[] = [];
    if (!localReviewActive) {
      try {
        const saved = window.localStorage.getItem(suggestionKey);
        if (saved)
          pins = validateSuggestionPins(
            JSON.parse(saved),
            activeProject.historicMap.widthPx,
            activeProject.historicMap.heightPx
          );
      } catch {
        // Invalid or unavailable browser storage must not load another map's notes.
      }
    }
    setSuggestionPins(pins);
    setEditingSuggestion(undefined);
    setHydratedSuggestionKey(suggestionIdentity);
  }, [
    suggestionIdentity,
    suggestionKey,
    localReviewActive,
    activeProject.historicMap.widthPx,
    activeProject.historicMap.heightPx
  ]);

  useEffect(() => {
    if (!localReviewActive && hydratedSuggestionKey === suggestionIdentity) {
      try {
        window.localStorage.setItem(suggestionKey, JSON.stringify(suggestionPins));
      } catch {
        /* Browser storage may be unavailable. */
      }
    }
  }, [suggestionIdentity, suggestionKey, hydratedSuggestionKey, suggestionPins, localReviewActive]);

  const analysis = useMemo(
    () =>
      analyzeGeoreference(
        controlPoints,
        activeProject.historicMap.widthPx,
        activeProject.historicMap.heightPx
      ),
    [activeProject.historicMap.heightPx, activeProject.historicMap.widthPx, controlPoints]
  );
  const candidateIsCurrent = Boolean(
    candidatePreview &&
    mapLoadState === "ready" &&
    revisionContextMatches(candidatePreview, revisionContextNow.context)
  );
  const candidateVisible = isDraftPreviewVisible({
    showCandidate,
    candidateIsCurrent,
    candidateImageMatches: candidateImage?.candidate === candidatePreview,
    movingPoint: Boolean(movingPoint),
    pendingHistoricPoint: Boolean(pendingHistoricPoint),
    editingSuggestion: Boolean(editingSuggestion)
  });
  const visiblePoints =
    candidateVisible && candidatePreview ? candidatePreview.candidatePoints : controlPoints;
  const currentWarp = currentWorkingWarp(workingWarp, suggestionIdentity, controlPoints);
  const selectedWarp = candidateVisible ? candidatePreview?.draftTransformation : currentWarp?.warp;
  const visibleWarp = showAffineBaseline ? undefined : selectedWarp;
  const visibleWarpImageSha256 = visibleWarp
    ? candidateVisible
      ? candidatePreview?.draftTransformationImageSha256
      : currentWarp?.imageSha256
    : undefined;
  const visibleBaselineAnalysis =
    candidateVisible && candidatePreview ? candidatePreview.analysis : analysis;
  const visibleAnalysis = useMemo(
    () =>
      visibleWarp
        ? piecewiseQaAnalysis(visibleBaselineAnalysis, visibleWarp, visiblePoints)
        : visibleBaselineAnalysis,
    [visibleWarp, visibleBaselineAnalysis, visiblePoints]
  );
  useEffect(() => {
    setShowAffineBaseline(false);
  }, [candidatePreview?.revisionSha256, workingWarp?.imageSha256]);
  useEffect(() => {
    if (workingWarp && !currentWarp) {
      setWorkingWarp(undefined);
      if (workingWarp.context === suggestionIdentity)
        setNotice(
          "The control points changed, so the applied local-warp draft was cleared. The displayed alignment now uses the affine fit; request or apply a new warp to review it again."
        );
    }
  }, [workingWarp, currentWarp, suggestionIdentity]);
  const removePointAvailable = Boolean(
    controlPoints.length &&
    !candidateVisible &&
    !pendingHistoricPoint &&
    !movingPoint &&
    !editingSuggestion &&
    hydratedProjectId === activeProject.id &&
    mapLoadState !== "loading" &&
    mapLoadState !== "error"
  );
  useEffect(() => {
    if (candidatePreview && !candidateIsCurrent) {
      setShowCandidate(false);
      setCandidatePreview(undefined);
    }
  }, [candidatePreview, candidateIsCurrent]);
  const overlayCorners = useMemo(() => {
    if (visibleWarp) {
      try {
        return warpOverlayLayout(visibleWarp, 1).corners;
      } catch {
        return undefined;
      }
    }
    return historicOverlayCorners(
      visibleAnalysis.transform,
      activeProject.historicMap.widthPx,
      activeProject.historicMap.reviewDisplayHeightPx ?? activeProject.historicMap.heightPx
    );
  }, [
    visibleAnalysis.transform,
    visibleWarp,
    activeProject.historicMap.widthPx,
    activeProject.historicMap.heightPx,
    activeProject.historicMap.reviewDisplayHeightPx
  ]);
  const canReviewOverlay = overlayCorners !== undefined;
  const residualResult = useMemo(
    () =>
      visibleWarp
        ? calculateResidualVectors(undefined, visiblePoints, (pixel) =>
            applyPiecewiseWarp(visibleWarp, pixel)
          )
        : calculateResidualVectors(visibleAnalysis.transform, visiblePoints),
    [visibleWarp, visibleAnalysis.transform, visiblePoints]
  );
  const isDemoProject = activeProject.id === demoProject.id;
  const historicViewportAspectRatio =
    activeProject.historicMap.widthPx /
    (activeProject.historicMap.reviewDisplayHeightPx ?? activeProject.historicMap.heightPx);
  const comparisonDragDisabledReason =
    mapLoadState === "loading" || mapLoadState === "error"
      ? "Open a map successfully before dragging points."
      : candidateVisible
        ? "Apply the AI draft or return to your working points before editing."
        : visibleWarp
          ? "Edit points in side-by-side view; point changes clear the local-warp draft."
          : editingSuggestion || movingPoint || pendingHistoricPoint
            ? "Finish or cancel the current point edit before dragging in this view."
            : !analysis.transform
              ? "Add at least three usable fit points before dragging in this view."
              : undefined;

  useEffect(() => {
    if (hydratedProjectId === activeProject.id && !localReviewActive) {
      window.localStorage.setItem(storageKeyFor(activeProject.id), JSON.stringify(controlPoints));
    }
  }, [activeProject.id, controlPoints, hydratedProjectId, localReviewActive]);

  function handleHistoricPick(point: HistoricPixel) {
    if (removePointModeRef.current) {
      setNotice(
        "Click a numbered landmark to remove its historic and modern points, or cancel removal."
      );
      return;
    }
    if (editingSuggestion) {
      setNotice("Save or cancel the current suggestion before placing a point.");
      return;
    }
    if (movingPoint) {
      if (movingPoint.side !== "historic") {
        setNotice("Click the modern map to move this point, or cancel the move.");
        return;
      }
      setControlPoints((existing) =>
        moveControlPoint(existing, movingPoint.id, { side: "historic", position: point })
      );
      setMovingPoint(undefined);
      setNotice(
        "Historic position updated. Recheck the landmark and its source before approval." +
          (pendingHistoricPoint
            ? " Your unfinished new point is still pending on the modern map."
            : "")
      );
      return;
    }
    setPendingHistoricPoint(point);
    setNotice(
      "Historic pixel " +
        point.x.toLocaleString() +
        ", " +
        point.y.toLocaleString() +
        " is ready. Now click its modern counterpart."
    );
  }

  function setHistoricMapInteractionMode(nextMode: HistoricMapInteractionMode) {
    removePointModeRef.current = false;
    setRemovePointMode(false);
    setHistoricInteractionMode(nextMode);
    setNotice(
      movingPoint?.side === "modern"
        ? "Click the modern map to move the selected point, or cancel the move."
        : movingPoint?.side === "historic"
          ? nextMode === "place"
            ? "Click the historic map to move the selected point, or cancel the move."
            : "Move around the historic scan, then switch to Place points to finish the move."
          : nextMode === "place"
            ? "Historic map point placement is enabled. Scroll to zoom, then click a landmark."
            : "Historic map navigation is enabled. Scroll to zoom, then drag or use the arrow keys to move around the scan."
    );
  }

  function startPointMove(id: string, side: PointMove["side"]) {
    if (removePointModeRef.current) return;
    if (editingSuggestion) {
      setNotice("Save or cancel the current suggestion before moving a point.");
      return;
    }
    if (mapLoadState === "loading" || mapLoadState === "error") {
      setNotice("Open a map successfully before moving a point.");
      return;
    }
    const point = controlPoints.find((candidate) => candidate.id === id);
    if (!point) {
      setNotice("That point is no longer available. Choose another point.");
      return;
    }
    setSelectedEditId(id);
    setMovingPoint({ id, side });
    if (side === "historic") {
      setWorkspaceView("side-by-side");
      setHistoricInteractionMode("place");
    }
    setNotice(
      "Moving " +
        point.label +
        ": click its new " +
        side +
        " position, or cancel the move." +
        (pendingHistoricPoint ? " Your unfinished new point will remain pending." : "")
    );
  }

  function cancelPointMove() {
    setMovingPoint(undefined);
    setNotice(
      pendingHistoricPoint
        ? "Move cancelled. Select the modern counterpart for your pending new point."
        : "Move cancelled. Existing point positions are unchanged."
    );
  }

  function handleDirectHistoricMove(id: string, position: HistoricPixel) {
    if (
      removePointModeRef.current ||
      pendingHistoricPoint ||
      movingPoint ||
      mapLoadState === "loading" ||
      mapLoadState === "error" ||
      !Number.isFinite(position.x) ||
      !Number.isFinite(position.y) ||
      position.x < 0 ||
      position.y < 0 ||
      position.x > activeProject.historicMap.widthPx ||
      position.y > activeProject.historicMap.heightPx
    )
      return;
    setSelectedEditId(id);
    setControlPoints((existing) => moveControlPoint(existing, id, { side: "historic", position }));
    setNotice(
      "Historic point moved. Its match is highlighted; the fit and QA have been recalculated."
    );
  }

  function handleDirectModernMove(id: string, position: MapCoordinate) {
    if (
      removePointModeRef.current ||
      pendingHistoricPoint ||
      movingPoint ||
      mapLoadState === "loading" ||
      mapLoadState === "error" ||
      position.crs !== "EPSG:4326" ||
      !Number.isFinite(position.longitude) ||
      !Number.isFinite(position.latitude) ||
      Math.abs(position.longitude) > 180 ||
      Math.abs(position.latitude) > 85.0511287798
    )
      return;
    setSelectedEditId(id);
    setControlPoints((existing) => moveControlPoint(existing, id, { side: "modern", position }));
    setNotice(
      "Modern point moved. Its match is highlighted; the fit and QA have been recalculated."
    );
  }

  function handleComparisonPointDrop(
    id: string,
    side: PointMove["side"],
    location: MapCoordinate,
    transformAtStart: AffineTransform | undefined
  ) {
    const result = resolveComparisonPointDrop({
      points: controlPoints,
      id,
      side,
      location,
      currentTransform: analysis.transform,
      transformAtStart,
      width: activeProject.historicMap.widthPx,
      height: activeProject.historicMap.heightPx,
      blocked: Boolean(comparisonDragDisabledReason || removePointModeRef.current)
    });
    if (!result.ok) {
      const explanation: Record<typeof result.reason, string> = {
        blocked: "Finish the current edit before dragging a point.",
        "missing-point": "The point is no longer enabled or available.",
        "stale-fit": "The fit changed during the drag; please try again.",
        "invalid-location": "The drop location is outside the supported map range.",
        "outside-image": "The drop is outside the historic image.",
        "invalid-transform": "The historic position could not be calculated from this fit.",
        "invalid-dimensions": "The historic image dimensions are invalid."
      };
      setNotice(explanation[result.reason] + " No point was moved.");
      return;
    }
    setControlPoints((existing) =>
      existing.some((point) => point.id === id && point.enabled)
        ? moveControlPoint(existing, id, result.move)
        : existing
    );
    setNotice(
      side === "historic" && result.point.role === "fit"
        ? "Historic fit point updated. The fit recalculated, so its predicted position may move again. Recheck the landmark and source."
        : "Point position updated. Recheck the landmark and source; QA has been recalculated."
    );
  }

  function handleModernPick(location: MapCoordinate) {
    if (removePointModeRef.current) return;
    if (movingPoint) {
      if (movingPoint.side !== "modern") {
        setNotice("Click the historic map to move this point, or cancel the move.");
        return;
      }
      setControlPoints((existing) =>
        moveControlPoint(existing, movingPoint.id, { side: "modern", position: location })
      );
      setMovingPoint(undefined);
      setNotice(
        "Modern position updated. Recheck the landmark and its source before approval." +
          (pendingHistoricPoint
            ? " Your unfinished new point is still pending on the modern map."
            : "")
      );
      return;
    }
    if (!pendingHistoricPoint) {
      setNotice("Choose the historical landmark first, then click its modern counterpart.");
      return;
    }

    let nextNumber = controlPoints.length + 1;
    const labels = new Set(controlPoints.map((point) => point.label));
    if (removedPoint) labels.add(removedPoint.point.label);
    while (labels.has("Candidate landmark " + nextNumber)) nextNumber += 1;
    const newPoint: GroundControlPoint = {
      id: "browser-gcp-" + Date.now(),
      label: "Candidate landmark " + nextNumber,
      kind: "other",
      historicPixel: pendingHistoricPoint,
      modernLocation: location,
      role: nextPointRole,
      confidence: "medium",
      enabled: true,
      reviewerNote: "Added in the browser demo; add a cited landmark source before approval."
    };
    setControlPoints((existing) => [...existing, newPoint]);
    setSelectedEditId(newPoint.id);
    setPendingHistoricPoint(undefined);
    setNotice(
      "Paired control point " +
        nextNumber +
        " added as a " +
        nextPointRole +
        " point. Review its landmark and source before approval."
    );
  }

  function toggleControlPoint(id: string) {
    if (removePointModeRef.current) return;
    setControlPoints((existing) =>
      existing.map((point) => (point.id === id ? { ...point, enabled: !point.enabled } : point))
    );
  }

  function changeRemovePointMode(enabled: boolean) {
    if (enabled && !removePointAvailable) return;
    removePointModeRef.current = enabled;
    setRemovePointMode(enabled);
    setNotice(
      enabled
        ? "Remove mode: click a numbered point on either map to remove its complete pair. Press Escape to cancel."
        : "Point removal cancelled. No points were removed."
    );
  }

  function removePointPair(id: string) {
    if (!removePointModeRef.current || !removePointAvailable) return;
    const result = removeControlPoint(controlPoints, id);
    if (!result.removed) return;
    removePointModeRef.current = false;
    setRemovePointMode(false);
    setRemovedPoint(result.removed);
    setControlPoints(result.points);
    setSelectedEditId(undefined);
    setNotice(
      "Removed the historic and modern point pair. The fit and QA have been recalculated. Use Undo removal to restore it."
    );
  }

  function undoPointRemoval() {
    if (
      !removedPoint ||
      removePointMode ||
      pendingHistoricPoint ||
      movingPoint ||
      editingSuggestion ||
      candidateVisible ||
      mapLoadState === "loading" ||
      mapLoadState === "error"
    )
      return;
    if (controlPoints.some((point) => point.id === removedPoint.point.id)) {
      setRemovedPoint(undefined);
      setNotice("The point pair is already present; no duplicate was added.");
      return;
    }
    setControlPoints((existing) => restoreControlPoint(existing, removedPoint));
    setSelectedEditId(removedPoint.point.id);
    setRemovedPoint(undefined);
    setNotice("The removed point pair was restored. The fit and QA have been recalculated.");
  }

  function resetCurrentProject() {
    removePointModeRef.current = false;
    setRemovePointMode(false);
    setRemovedPoint(undefined);
    window.localStorage.removeItem(storageKeyFor(activeProject.id));
    setControlPoints(cloneControlPoints(activeProject.controlPoints));
    setAiFindingState(undefined);
    setPendingHistoricPoint(undefined);
    setMovingPoint(undefined);
    setSelectedEditId(undefined);
    setNotice("The saved control points for this map were cleared.");
  }

  function handleOpenRepositoryMap(input: { mapId: string; issueNumber?: number }) {
    if (
      editingSuggestion &&
      !window.confirm("Discard the unsaved suggestion before opening another map?")
    )
      return;
    setMovingPoint(undefined);
    setPinnedImage(undefined);
    setAiFindingState(undefined);
    setEditingSuggestion(undefined);
    setLocalImageUrl(undefined);
    setRequestedMapId(input.mapId);
    setMapLoadRevision((revision) => revision + 1);
    setActiveIssueNumber(input.issueNumber);
    setLocalReviewActive(false);
    setMapLoadState("loading");
    setShowLauncher(false);
    updateReviewLocation(input.mapId, input.issueNumber);
  }

  async function handleOpenLocalReview(input: {
    file: File;
    issueNumber?: number;
    mapId?: string;
  }) {
    if (
      editingSuggestion &&
      !window.confirm("Discard the unsaved suggestion before opening another map?")
    )
      return;
    const imageUrl = URL.createObjectURL(input.file);
    setNotice("Preparing the private local review copy in this browser session.");
    try {
      const dimensions = await readImageDimensions(imageUrl);
      const project = projectFromLocalReview({
        id: input.mapId ?? localMapIdFromFileName(input.file.name),
        title: input.file.name,
        imageUrl,
        widthPx: dimensions.width,
        heightPx: dimensions.height,
        issueNumber: input.issueNumber
      });
      setPinnedImage(undefined);
      setAiFindingState(undefined);
      setLocalImageUrl(imageUrl);
      setRequestedMapId(undefined);
      setActiveIssueNumber(input.issueNumber);
      setLocalReviewActive(true);
      setActiveProject(project);
      setMapLoadState("ready");
      setShowLauncher(false);
      updateReviewLocation();
      setNotice(
        "Loaded " +
          input.file.name +
          " only in this browser session. Record source, date, and rights in the Issue before approval."
      );
    } catch {
      URL.revokeObjectURL(imageUrl);
      setNotice(
        "The selected file could not be read as an image. Convert a map page to PNG, JPEG, or WebP."
      );
    }
  }

  function applyManualRevision(value: ManualRevisionApply): boolean {
    if (value.draftTransformation && !value.draftTransformationImageSha256) return false;
    if (
      mapLoadState !== "ready" ||
      pendingHistoricPoint ||
      movingPoint ||
      editingSuggestion ||
      removePointModeRef.current ||
      !revisionContextMatches(value, {
        projectId: activeProject.id,
        imageUrl: displayProject.historicMap.rawImageUrl,
        widthPx: activeProject.historicMap.widthPx,
        heightPx: activeProject.historicMap.heightPx,
        issueNumber: activeIssueNumber,
        pointSnapshot: JSON.stringify(controlPoints)
      })
    )
      return false;
    const url = URL.createObjectURL(value.image);
    setPinnedImage({
      projectId: activeProject.id,
      sourceUrl: activeProject.historicMap.rawImageUrl,
      url
    });
    setControlPoints(value.candidatePoints);
    setWorkingWarp(
      value.draftTransformation && value.draftTransformationImageSha256
        ? {
            warp: value.draftTransformation,
            imageSha256: value.draftTransformationImageSha256,
            context: suggestionIdentity,
            pointSnapshot: JSON.stringify(value.candidatePoints)
          }
        : undefined
    );
    setRemovedPoint(undefined);
    setAiFindingState({
      context: roadCaptureContext,
      revisionSha256: value.revisionSha256,
      findings: value.findings,
      reviewerFindings: value.reviewerFindings,
      reviewerWarning: value.reviewerWarning,
      draftWarning: value.draftWarning
    });
    setSelectedEditId(undefined);
    setNotice(
      value.draftTransformation
        ? "Applied the local-warp transformation and points as an unapproved draft. Review the AI findings, landmarks, and independent checks."
        : "Applied proposed points as an unapproved draft. Review the AI findings, landmarks, and independent checks."
    );
    return true;
  }

  function showMatchingFindings(
    value: ManualRevisionContext & {
      revisionSha256: string;
      findings: RevisionFinding[];
      reviewerFindings: ReviewerFinding[];
      reviewerWarning?: string;
      draftWarning?: string;
    }
  ) {
    const current = revisionCurrent.current;
    if (current.disabled || !revisionContextMatches(value, current.context)) return;
    setAiFindingState({
      context: current.roadCaptureContext,
      revisionSha256: value.revisionSha256,
      findings: value.findings,
      reviewerFindings: value.reviewerFindings,
      reviewerWarning: value.reviewerWarning,
      draftWarning: value.draftWarning
    });
  }

  function clearVisibleReviewFindings(context: ManualRevisionContext) {
    const current = revisionCurrent.current;
    if (!revisionContextMatches(context, current.context)) return;
    setAiFindingState(undefined);
    setFindingFocus(undefined);
  }

  const closeReviewMenus = () => {
    for (const menu of [
      aiFindingMenuRef.current,
      mapSuggestionMenuRef.current,
      reviewerPinMenuRef.current
    ]) {
      if (menu) menu.open = false;
    }
  };

  const mapOverlayToolbar = (
    <>
      <div className="workspace-view-switch" role="group" aria-label="Map viewing mode">
        <button
          type="button"
          aria-pressed={workspaceView === "side-by-side"}
          disabled={Boolean(editingSuggestion)}
          onClick={() => setWorkspaceView("side-by-side")}
        >
          Side-by-side
        </button>
        <button
          type="button"
          aria-pressed={workspaceView === "overlay"}
          onClick={() => setWorkspaceView("overlay")}
        >
          Overlay
        </button>
      </div>
      <button
        type="button"
        className="workspace-remove-point"
        aria-pressed={removePointMode}
        disabled={!removePointAvailable && !removePointMode}
        onClick={() => changeRemovePointMode(!removePointMode)}
      >
        {removePointMode ? "Cancel removal" : "Remove point"}
      </button>
      {removedPoint ? (
        <button
          type="button"
          className="workspace-remove-undo"
          disabled={Boolean(
            removePointMode ||
            pendingHistoricPoint ||
            movingPoint ||
            editingSuggestion ||
            candidateVisible ||
            mapLoadState === "loading" ||
            mapLoadState === "error"
          )}
          onClick={undoPointRemoval}
        >
          Undo removal
        </button>
      ) : null}
      {candidateIsCurrent && candidatePreview ? (
        <DisplayedAlignmentControl
          showCandidate={showCandidate}
          candidateVisible={candidateVisible}
          applicableToCurrentPoints={candidatePreview.applicableToCurrentPoints}
          draftWarning={candidatePreview.draftWarning}
          disabled={Boolean(
            editingSuggestion || movingPoint || pendingHistoricPoint || removePointMode
          )}
          onShowCandidate={() => setShowCandidate(true)}
          onShowWorking={() => setShowCandidate(false)}
        />
      ) : null}
      {selectedWarp ? (
        <div
          className="workspace-draft-selector"
          role="group"
          aria-label="Transformation comparison"
        >
          <strong>Transformation</strong>
          <button
            type="button"
            aria-pressed={!showAffineBaseline}
            disabled={Boolean(editingSuggestion)}
            onClick={() => setShowAffineBaseline(false)}
          >
            Local warp
          </button>
          <button
            type="button"
            aria-pressed={showAffineBaseline}
            disabled={Boolean(editingSuggestion) || !visibleBaselineAnalysis.transform}
            onClick={() => setShowAffineBaseline(true)}
          >
            Affine baseline
          </button>
          <p className="workspace-draft-status">Submission uses the displayed transformation.</p>
        </div>
      ) : null}
      {workspaceView === "overlay" ? (
        <>
          <div className="workspace-map-opacity">
            <label htmlFor="overlay-opacity">Opacity: {Math.round(overlayOpacity * 100)}%</label>
            <input
              id="overlay-opacity"
              max="1"
              min="0"
              onChange={(event) => setOverlayOpacity(Number(event.target.value))}
              step="0.05"
              type="range"
              value={overlayOpacity}
              aria-valuetext={`${Math.round(overlayOpacity * 100)}%`}
            />
          </div>
          <div className="workspace-map-display">
            <label htmlFor="overlay-style">Historic map display</label>
            <select
              id="overlay-style"
              onChange={(event) => setOverlayStyle(event.target.value as HistoricOverlayStyle)}
              value={overlayStyle}
            >
              <option value="ink">Transparent light background</option>
              <option value="original">Original translucent scan</option>
            </select>
          </div>
        </>
      ) : null}
      <div
        className="workspace-map-review-dropdowns"
        aria-label="Map review tools"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          const openMenu = [
            aiFindingMenuRef.current,
            mapSuggestionMenuRef.current,
            reviewerPinMenuRef.current
          ].find((menu) => menu?.open);
          if (!openMenu) return;
          event.preventDefault();
          event.stopPropagation();
          closeReviewMenus();
          openMenu.querySelector("summary")?.focus();
        }}
      >
        <details
          className="workspace-taskbar-section"
          name="workspace-map-review"
          ref={aiFindingMenuRef}
        >
          <summary>AI review findings</summary>
          <AiReviewFindings
            findings={aiFindings}
            completedFindingIds={completedFindingIds}
            onToggleFinding={setFindingCompleted}
            onClearCompleted={clearFindingProgress}
            progressPersistence={findingProgress.persistent ? "persistent" : "session"}
            reviewerFindings={reviewerFindings}
            reviewerWarning={reviewerWarning}
            draftWarning={draftWarning}
            controlPoints={visiblePoints}
            transformAvailable={Boolean(visibleWarp || visibleAnalysis.transform)}
            selectedId={comparisonFindingFocus?.finding.id}
            onSelect={selectAiFinding}
            showReviewerFindings={false}
          />
        </details>
        <details
          className="workspace-taskbar-section"
          name="workspace-map-review"
          ref={mapSuggestionMenuRef}
        >
          <summary>Map suggestions</summary>
          <div ref={setSuggestionListTarget} />
        </details>
        <details
          className="workspace-taskbar-section"
          name="workspace-map-review"
          ref={reviewerPinMenuRef}
        >
          <summary>Reviewer pins</summary>
          <AiReviewFindings
            findings={aiFindings}
            completedFindingIds={completedFindingIds}
            onToggleFinding={setFindingCompleted}
            onClearCompleted={clearFindingProgress}
            progressPersistence={findingProgress.persistent ? "persistent" : "session"}
            reviewerFindings={reviewerFindings}
            reviewerWarning={reviewerWarning}
            draftWarning={draftWarning}
            controlPoints={visiblePoints}
            transformAvailable={Boolean(visibleWarp || visibleAnalysis.transform)}
            selectedId={comparisonFindingFocus?.finding.id}
            onSelect={selectAiFinding}
            showAiFindings={false}
          />
        </details>
      </div>
    </>
  );

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <p className="product-name">MAP / TIME</p>
          <h1>Historical map georeferencing workbench</h1>
          <p className="product-subtitle">
            Human-reviewed control points, provisional overlays, and evidence-aware zoning research.
          </p>
        </div>
      </header>

      <p className="notice" role="status">
        {notice}
      </p>
      {editingSuggestion ? (
        <p className="notice" role="status">
          You have an unsaved suggestion. Save or cancel it before sharing.
        </p>
      ) : null}

      {showLauncher ? (
        <PrivateReviewLauncher
          onOpenIntake={handleOpenRepositoryMap}
          onOpenLocalReview={handleOpenLocalReview}
        />
      ) : null}

      {requestedMapId || localReviewActive ? (
        <section className="issue-context panel" aria-label="GitHub Issue workspace">
          <div>
            <p className="eyebrow">GitHub Issue workspace</p>
            <h2>
              {mapLoadState === "loading"
                ? "Loading map intake record"
                : "Map review: " + activeProject.id}
            </h2>
            <p>
              Map ID: <code>{activeProject.id}</code>
              {activeIssueNumber ? " · Issue #" + activeIssueNumber : ""}
            </p>
            <p className="panel-note">
              Pick landmarks and review the provisional overlay here. You can optionally save a
              GitHub token in this browser and mark the Issue for review. The overlay is a browser
              preview, not an approved georeferenced artifact.
            </p>
            {localReviewActive ? (
              <p className="panel-note">
                Local review points exist only in this tab and will be lost on reload or close.
                Download point data before leaving if you need a separate record.
              </p>
            ) : null}
          </div>
          <div className="issue-context-actions">
            <button className="text-button" onClick={() => setShowLauncher(true)} type="button">
              Choose another map
            </button>
          </div>
        </section>
      ) : null}

      {savedWarpPending ? (
        <p className="panel-note" role="status">
          Checking the Issue's saved transformation…
        </p>
      ) : savedWarpBlocked ? (
        <section className="panel" role="alert">
          <p>
            The saved review could not be restored or verified. The displayed map may not include
            its local warp. Your current points were not changed.
          </p>
          <p>
            Retry after checking the image, GitHub access and saved points. Continuing with the
            current view can replace the saved transformation when you submit.
          </p>
          <button
            type="button"
            onClick={() => {
              setSavedWarpLoad({ key: savedWarpKey, state: "checking" });
              setSavedWarpRetry((n) => n + 1);
            }}
          >
            Retry saved review
          </button>{" "}
          <button
            type="button"
            onClick={() => setSavedWarpLoad({ key: savedWarpKey, state: "acknowledged" })}
          >
            Continue with current view
          </button>
        </section>
      ) : null}
      <ManualRevisionImport
        key={JSON.stringify([
          activeProject.id,
          activeIssueNumber,
          activeProject.historicMap.rawImageUrl
        ])}
        project={displayProject}
        issueNumber={activeIssueNumber}
        points={controlPoints}
        disabled={
          mapLoadState !== "ready" ||
          hydratedProjectId !== activeProject.id ||
          savedWarpPending ||
          Boolean(pendingHistoricPoint || movingPoint || editingSuggestion || removePointMode)
        }
        onApply={applyManualRevision}
        onClearFindings={clearVisibleReviewFindings}
        onPreviewCandidate={(candidate) => {
          setCandidatePreview(candidate);
          setShowCandidate(
            Boolean(
              candidate &&
              !candidate.draftWarning &&
              (candidate.draftTransformation ||
                candidate.changedCount > 0 ||
                controlPoints.length === 0 ||
                !candidate.applicableToCurrentPoints)
            )
          );
        }}
        onMatchingFindings={showMatchingFindings}
        onDraftFindings={showMatchingFindings}
      />

      <section className="workbench" aria-label="Map review workspace">
        {landmarkSuggestionsFor(activeProject.id).length ? (
          <div className="edit-preliminary-suggestions">
            <LandmarkSuggestions mapId={activeProject.id} />
          </div>
        ) : null}

        <section className="review-workbench comparison-workbench" aria-label="Unified map editor">
          <div className="unified-map-column">
            {workspaceView === "overlay" && !canReviewOverlay ? (
              <p className="overlay-unavailable" role="status">
                Add at least three enabled, non-collinear fit points to display the overlay.
              </p>
            ) : null}

            {workspaceView === "overlay" ? (
              <fieldset
                disabled={candidateVisible || Boolean(comparisonDragDisabledReason)}
                className="workspace-comparison-options"
              >
                <legend>When points overlap, move</legend>
                <label>
                  <input
                    type="radio"
                    name="comparison-drag-side"
                    checked={comparisonDragSide === "modern"}
                    onChange={() => setComparisonDragSide("modern")}
                  />{" "}
                  Modern point
                </label>
                <label>
                  <input
                    type="radio"
                    name="comparison-drag-side"
                    checked={comparisonDragSide === "historic"}
                    onChange={() => setComparisonDragSide("historic")}
                  />{" "}
                  Historic point
                </label>
                <span className="workspace-comparison-legend">
                  Hollow ring: predicted historic position · Solid circle: selected modern position
                </span>
              </fieldset>
            ) : null}
            <div
              className={`workspace-maps ${workspaceView === "overlay" ? "is-overlay" : "is-side-by-side"}`}
              role="group"
              aria-label={
                workspaceView === "side-by-side"
                  ? "Historic and modern maps side by side"
                  : "Historic overlay map"
              }
            >
              <ModernMapPane
                controlPoints={visiblePoints}
                aiFindings={aiFindings}
                reviewerFindings={reviewerFindings}
                findingFocus={comparisonFindingFocus}
                onSelectAiFinding={selectAiFinding}
                mapId={activeProject.id}
                mapOverlayToolbar={mapOverlayToolbar}
                roadCaptureContext={roadCaptureContext}
                onRoadCandidateCapture={candidateVisible ? undefined : handleRoadCandidateCapture}
                suggestionPins={suggestionPins}
                suggestionListTarget={suggestionListTarget}
                editingSuggestion={editingSuggestion}
                onEditingSuggestionChange={(pin) => {
                  if (pin) {
                    setWorkspaceView("overlay");
                  }
                  setEditingSuggestion(pin);
                }}
                suggestionEditingEnabled={
                  !removePointMode &&
                  !pendingHistoricPoint &&
                  !movingPoint &&
                  mapLoadState !== "loading" &&
                  mapLoadState !== "error" &&
                  hydratedSuggestionKey === suggestionIdentity
                }
                onSaveSuggestion={(pin) =>
                  setSuggestionPins((pins) =>
                    pins.some((item) => item.id === pin.id)
                      ? pins.map((item) => (item.id === pin.id ? pin : item))
                      : [...pins, pin]
                  )
                }
                onDeleteSuggestion={(id) =>
                  setSuggestionPins((pins) => removeSuggestionPin(pins, id))
                }
                onSetSuggestionLink={(firstId, secondId, linked) =>
                  setSuggestionPins((pins) =>
                    pins.some((pin) => pin.id === firstId) &&
                    pins.some((pin) => pin.id === secondId)
                      ? setSuggestionPinLink(pins, firstId, secondId, linked)
                      : pins
                  )
                }
                historicHeight={
                  activeProject.historicMap.reviewDisplayHeightPx ??
                  activeProject.historicMap.heightPx
                }
                historicDisplayHeight={activeProject.historicMap.reviewDisplayHeightPx}
                historicImageUrl={
                  candidateVisible && candidateImage
                    ? candidateImage.url
                    : displayProject.historicMap.rawImageUrl
                }
                historicTransform={visibleAnalysis.transform}
                historicWarp={visibleWarp}
                historicWidth={activeProject.historicMap.widthPx}
                initialView={activeProject.modernMapView}
                onPick={handleModernPick}
                overlayCorners={overlayCorners}
                overlayOpacity={overlayOpacity}
                overlayStyle={overlayStyle}
                showOverlay={workspaceView === "overlay"}
                viewportAspectRatio={historicViewportAspectRatio}
                comparisonMode={workspaceView === "overlay"}
                allowMapPick={Boolean(
                  (pendingHistoricPoint || movingPoint?.side === "modern") &&
                  !editingSuggestion &&
                  !candidateVisible
                )}
                pointDragEnabled={
                  !candidateVisible &&
                  !removePointMode &&
                  !pendingHistoricPoint &&
                  !movingPoint &&
                  !editingSuggestion &&
                  mapLoadState !== "loading" &&
                  mapLoadState !== "error"
                }
                movingPointId={candidateVisible ? undefined : movingPoint?.id}
                selectedPointId={candidateVisible ? undefined : selectedEditId}
                onSelectPoint={setSelectedEditId}
                removePointMode={removePointMode}
                onRemovePoint={removePointPair}
                onRemovePointAmbiguous={() =>
                  setNotice("Points overlap here. Zoom in and click one point to remove its pair.")
                }
                onMovePoint={handleDirectModernMove}
                comparisonDragSide={comparisonDragSide}
                comparisonDragEnabled={!comparisonDragDisabledReason && !removePointMode}
                onComparisonPointDrop={handleComparisonPointDrop}
                residualVectors={residualResult.vectors}
                selectedComparisonId={candidateVisible ? undefined : selectedEditId}
              />

              <div className="workspace-historic-pane" hidden={workspaceView !== "side-by-side"}>
                <fieldset disabled={candidateVisible} className="unified-historic-scan">
                  <HistoricMapPane
                    key={suggestionIdentity}
                    controlPoints={visiblePoints}
                    findingFocus={
                      workspaceView === "side-by-side" ? comparisonFindingFocus : undefined
                    }
                    findingFocusIsReviewer={reviewerFindings.some(
                      (finding) => finding.id === comparisonFindingFocus?.finding.id
                    )}
                    interactionMode={candidateVisible ? "navigate" : historicInteractionMode}
                    map={
                      candidateVisible && candidateImage
                        ? { ...displayProject.historicMap, rawImageUrl: candidateImage.url }
                        : displayProject.historicMap
                    }
                    movingPointId={candidateVisible ? undefined : movingPoint?.id}
                    selectedPointId={candidateVisible ? undefined : selectedEditId}
                    onSelectPoint={setSelectedEditId}
                    onMovePoint={handleDirectHistoricMove}
                    pointDragEnabled={
                      !candidateVisible &&
                      !removePointMode &&
                      !pendingHistoricPoint &&
                      !movingPoint &&
                      !editingSuggestion &&
                      mapLoadState !== "loading" &&
                      mapLoadState !== "error"
                    }
                    nextPointRole={nextPointRole}
                    removePointMode={removePointMode}
                    removePointAvailable={removePointAvailable}
                    onRemovePointModeChange={changeRemovePointMode}
                    onRemovePoint={removePointPair}
                    onClearPoints={resetCurrentProject}
                    onInteractionModeChange={setHistoricMapInteractionMode}
                    onPick={candidateVisible ? () => {} : handleHistoricPick}
                    onPointRoleChange={setNextPointRole}
                    pendingPoint={pendingHistoricPoint}
                  />
                </fieldset>
              </div>
            </div>
            {!candidateVisible ? (
              <SelectedPointControls
                points={controlPoints}
                selectedId={selectedEditId}
                movingPoint={movingPoint}
                disabled={
                  Boolean(pendingHistoricPoint) ||
                  removePointMode ||
                  mapLoadState === "loading" ||
                  mapLoadState === "error"
                }
                onToggle={toggleControlPoint}
                onMove={(id, side) => {
                  if (side === "historic") setWorkspaceView("side-by-side");
                  startPointMove(id, side);
                }}
                onCancelMove={cancelPointMove}
              />
            ) : null}
            <div className="workspace-review-actions">
              <QaPanel
                analysis={visibleAnalysis}
                method={visibleWarp ? "Piecewise warp (draft)" : undefined}
              />
              <PointDataDialog busy={approvalInProgress}>
                <PointDataDownload
                  project={displayProject}
                  roadCandidateCaptures={roadCandidateCaptures.filter((capture) =>
                    visiblePoints.some(
                      (point) =>
                        point.id === capture.pointId &&
                        point.modernLocation.longitude === capture.longitude &&
                        point.modernLocation.latitude === capture.latitude
                    )
                  )}
                  suggestionPins={suggestionPins}
                  hasPendingSuggestion={Boolean(editingSuggestion)}
                  controlPoints={visiblePoints}
                  analysis={visibleAnalysis}
                  draftTransformation={visibleWarp}
                  draftTransformationImageSha256={visibleWarpImageSha256}
                  usingAiDraftPreview={candidateVisible}
                  aiDraftWarning={candidateVisible ? candidatePreview?.draftWarning : undefined}
                  aiDraftRevisionSha256={
                    candidateVisible ? candidatePreview?.revisionSha256 : undefined
                  }
                  reviewImageUrl={candidateVisible ? candidateImage?.url : undefined}
                  aiDraftPreviewLoading={Boolean(
                    showCandidate && candidateIsCurrent && !candidateVisible
                  )}
                  onApprovalInProgressChange={setApprovalInProgress}
                  issueNumber={activeIssueNumber}
                  localReviewActive={localReviewActive}
                  remoteSubmitBlocked={savedWarpPending || savedWarpBlocked}
                  disabled={
                    (showCandidate && candidateIsCurrent && !candidateVisible) ||
                    removePointMode ||
                    mapLoadState === "loading" ||
                    mapLoadState === "error"
                  }
                  hasPendingPoint={Boolean(pendingHistoricPoint)}
                  isMovePending={Boolean(movingPoint)}
                />
              </PointDataDialog>
            </div>
          </div>
        </section>
      </section>

      <section className="lower-panels edit-lower-panels">
        <ResearchFinding
          evidence={activeProject.zoningEvidence}
          finding={activeProject.sampleFinding}
        />
      </section>

      <footer className="app-footer">
        <p>
          {isDemoProject ? "Demo fixture only. " : "Draft research workspace. "}
          Historic zoning findings require the ordinance text, adopted zoning map, temporal
          jurisdiction boundary, source citations, and human review.
        </p>
      </footer>
    </main>
  );
}

function storageKeyFor(projectId: string): string {
  return "map-georeference-pipeline.control-points.v1." + projectId;
}

function suggestionStorageKey(project: GeoreferenceProject, issueNumber?: number): string {
  const map = project.historicMap;
  return (
    "map-georeference-pipeline.suggestion-pins.v1." +
    project.id +
    "." +
    (issueNumber ?? "no-issue") +
    "." +
    map.widthPx +
    "x" +
    map.heightPx +
    "." +
    encodeURIComponent(map.rawImageUrl)
  );
}

function readStoredControlPoints(project: GeoreferenceProject): GroundControlPoint[] {
  try {
    const stored = window.localStorage.getItem(storageKeyFor(project.id));
    if (!stored) {
      return cloneControlPoints(project.controlPoints);
    }
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed)
      ? (parsed as GroundControlPoint[])
      : cloneControlPoints(project.controlPoints);
  } catch {
    return cloneControlPoints(project.controlPoints);
  }
}

function cloneControlPoints(controlPoints: GroundControlPoint[]): GroundControlPoint[] {
  return controlPoints.map((controlPoint) => ({
    ...controlPoint,
    historicPixel: { ...controlPoint.historicPixel },
    modernLocation: { ...controlPoint.modernLocation }
  }));
}

function updateReviewLocation(mapId?: string, issueNumber?: number) {
  const query = new URLSearchParams(window.location.search);
  if (mapId) {
    query.set("map", mapId);
  } else {
    query.delete("map");
  }
  if (issueNumber) {
    query.set("issue", String(issueNumber));
  } else {
    query.delete("issue");
  }
  const suffix = query.toString();
  window.history.replaceState(null, "", window.location.pathname + (suffix ? "?" + suffix : ""));
}

function readImageDimensions(imageUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error("Image could not be decoded."));
    image.src = imageUrl;
  });
}
