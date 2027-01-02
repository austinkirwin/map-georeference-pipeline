import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { GroundControlPoint, MapCoordinate, ModernMapView } from "../domain/types";
import { DEFAULT_REFERENCE_STYLE_URL, resolveReferenceBasemap } from "../lib/basemap";
import {
  captureRoadCandidates,
  type RoadCandidateCapture,
  type RoadCaptureMap
} from "../lib/roadCandidateCapture";
import {
  pruneRoadCaptureFingerprints,
  roadCaptureFingerprint,
  type RoadCaptureFingerprintEntry
} from "../lib/roadCaptureState";
import { comparisonGeoJson } from "../lib/comparisonMapData";
import { controlPointNumbers } from "../lib/controlPointNumbers";
import {
  applyAffineTransform,
  fromWebMercator,
  toWebMercator,
  type AffineTransform
} from "../lib/georeference";
import { applyPiecewiseWarp, inversePiecewiseWarp, type PiecewiseWarp } from "../lib/piecewiseWarp";
import { drawWarpOverlay, warpOverlayLayout } from "../lib/warpOverlay";
import { historicPixelFromMapCoordinate } from "../lib/inverseAffine";
import { MAX_SUGGESTION_PINS, type SuggestionPin } from "../lib/suggestionPins";
import { findingHistoricPixel } from "../lib/aiFindingLocation";
import type { RevisionFinding } from "../lib/reviewRevision";
import type { ReviewerFinding } from "../lib/reviewerFindings";
import { historicExtentBounds, type GeographicBounds } from "../lib/historicExtent";
import type { HistoricOverlayCorners } from "../lib/historicOverlay";
import { fadeLightBackground, type HistoricOverlayStyle } from "../lib/overlayTransparency";
import { createOverlaySnapshot } from "../lib/overlaySnapshot";
import type { ResidualVector } from "../lib/residualVectors";
import { installModernPointDrag } from "./modernPointDrag";
import { parsePlaceCandidates, type PlaceCandidate } from "../lib/placeSearch";

interface ModernMapPaneProps {
  controlPoints: GroundControlPoint[];
  mapId?: string;
  roadCaptureContext?: string;
  onRoadCandidateCapture?: (capture: RoadCandidateCapture, context: string) => void;
  onPick: (point: MapCoordinate) => void;
  showOverlay: boolean;
  overlayOpacity: number;
  overlayStyle: HistoricOverlayStyle;
  historicImageUrl: string;
  overlayCorners?: HistoricOverlayCorners;
  viewportAspectRatio: number;
  historicTransform?: AffineTransform;
  historicWarp?: PiecewiseWarp;
  historicWidth: number;
  historicHeight: number;
  historicDisplayHeight?: number;
  initialView?: ModernMapView;
  comparisonMode?: boolean;
  residualVectors?: ResidualVector[];
  selectedComparisonId?: string;
  movingPointId?: string;
  selectedPointId?: string;
  pointDragEnabled?: boolean;
  removePointMode?: boolean;
  onRemovePoint?: (id: string) => void;
  onRemovePointAmbiguous?: () => void;
  onSelectPoint?: (id: string) => void;
  onMovePoint?: (id: string, location: MapCoordinate) => void;
  toolbarContent?: ReactNode;
  /** Controls owned by the surrounding workspace, displayed over the map. */
  mapOverlayToolbar?: ReactNode;
  /** Optional taskbar destination for the existing suggestion list. */
  suggestionListTarget?: HTMLElement | null;
  allowMapPick?: boolean;
  suggestionPins?: SuggestionPin[];
  aiFindings?: RevisionFinding[];
  reviewerFindings?: ReviewerFinding[];
  findingFocus?: { finding: RevisionFinding; sequence: number };
  onSelectAiFinding?: (finding: RevisionFinding) => void;
  editingSuggestion?: SuggestionPin;
  suggestionEditingEnabled?: boolean;
  onEditingSuggestionChange?: (pin: SuggestionPin | undefined) => void;
  onSaveSuggestion?: (pin: SuggestionPin) => void;
  onDeleteSuggestion?: (id: string) => void;
  onSetSuggestionLink?: (firstId: string, secondId: string, linked: boolean) => void;
  comparisonDragSide?: "historic" | "modern";
  comparisonDragEnabled?: boolean;
  onComparisonPointDrop?: (
    id: string,
    side: "historic" | "modern",
    location: MapCoordinate,
    transformAtStart: AffineTransform | undefined
  ) => void;
}

const sourceId = "control-points";
const comparisonSourceId = "point-comparison";
const comparisonLineLayerId = "point-comparison-lines";
const comparisonPredictedLayerId = "point-comparison-predicted";
const overlaySourceId = "historical-overlay";
const overlayLayerId = "historical-overlay-layer";
const suggestionLinkSourceId = "suggestion-pin-links";
const suggestionLinkOutlineId = "suggestion-pin-link-outline";
const suggestionLinkLayerId = "suggestion-pin-link-lines";
const referenceBasemap = resolveReferenceBasemap(import.meta.env);
const noResidualVectors: ResidualVector[] = [];
const noSuggestionPins: SuggestionPin[] = [];
const noAiFindings: RevisionFinding[] = [];
const noReviewerFindings: ReviewerFinding[] = [];

export interface SavedMapCamera {
  mapId: string;
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

/** Preserve the user's viewport across view switches, but not across maps. */
export function cameraForMap(camera: SavedMapCamera | undefined, mapId: string | undefined) {
  return mapId && camera?.mapId === mapId ? camera : undefined;
}

export function ModernMapPane({
  controlPoints,
  mapId,
  roadCaptureContext,
  onRoadCandidateCapture,
  onPick,
  showOverlay,
  overlayOpacity,
  overlayStyle,
  historicImageUrl,
  overlayCorners,
  viewportAspectRatio,
  historicTransform,
  historicWarp,
  historicWidth,
  historicHeight,
  historicDisplayHeight,
  initialView,
  comparisonMode = false,
  residualVectors = noResidualVectors,
  selectedComparisonId,
  movingPointId,
  selectedPointId,
  pointDragEnabled = false,
  removePointMode = false,
  onRemovePoint,
  onRemovePointAmbiguous,
  onSelectPoint,
  onMovePoint,
  toolbarContent,
  mapOverlayToolbar,
  suggestionListTarget,
  allowMapPick = true,
  suggestionPins = noSuggestionPins,
  aiFindings = noAiFindings,
  reviewerFindings = noReviewerFindings,
  findingFocus,
  onSelectAiFinding,
  editingSuggestion,
  suggestionEditingEnabled = false,
  onEditingSuggestionChange,
  onSaveSuggestion,
  onDeleteSuggestion,
  onSetSuggestionLink,
  comparisonDragSide = "modern",
  comparisonDragEnabled = true,
  onComparisonPointDrop
}: ModernMapPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const savedCameraRef = useRef<SavedMapCamera | undefined>(undefined);
  const placeSearchSequenceRef = useRef(0);
  const captureRoadsRef = useRef<(() => void) | undefined>(undefined);
  const pruneRoadCaptureFingerprintsRef = useRef<
    ((points: GroundControlPoint[]) => void) | undefined
  >(undefined);
  const roadCaptureInputRef = useRef({ mapId, roadCaptureContext, onRoadCandidateCapture });
  roadCaptureInputRef.current = { mapId, roadCaptureContext, onRoadCandidateCapture };
  const onPickRef = useRef(onPick);
  const pointsRef = useRef(controlPoints);
  const residualVectorsRef = useRef(residualVectors);
  const selectedComparisonIdRef = useRef(selectedComparisonId);
  const movingPointIdRef = useRef(movingPointId);
  const selectedPointIdRef = useRef(selectedPointId);
  const pointDragEnabledRef = useRef(pointDragEnabled);
  const removalStateRef = useRef({ removePointMode, onRemovePoint, onRemovePointAmbiguous });
  removalStateRef.current = { removePointMode, onRemovePoint, onRemovePointAmbiguous };
  const onSelectPointRef = useRef(onSelectPoint);
  const onMovePointRef = useRef(onMovePoint);
  const cancelModernDragRef = useRef<(() => void) | undefined>(undefined);
  const allowMapPickRef = useRef(allowMapPick);
  const comparisonDragSideRef = useRef(comparisonDragSide);
  const comparisonDragEnabledRef = useRef(comparisonDragEnabled);
  const historicTransformRef = useRef(historicTransform);
  const historicWarpRef = useRef(historicWarp);
  historicWarpRef.current = historicWarp;
  const overlayCornersRef = useRef(overlayCorners);
  overlayCornersRef.current = overlayCorners;
  const findingFocusRef = useRef(findingFocus);
  findingFocusRef.current = findingFocus;
  const comparisonPointDropRef = useRef(onComparisonPointDrop);
  const cancelComparisonDragRef = useRef<(() => void) | undefined>(undefined);
  const showOverlayRef = useRef(showOverlay);
  const overlayOpacityRef = useRef(overlayOpacity);
  const overlayStyleRef = useRef(overlayStyle);
  const restyleOverlayRef = useRef<((style: HistoricOverlayStyle) => void) | undefined>(undefined);
  const [runtimeBasemapError, setRuntimeBasemapError] = useState<string>();
  const [overlayError, setOverlayError] = useState<string>();
  const [overlayResolutionNotice, setOverlayResolutionNotice] = useState<string>();
  const [overlayStyleError, setOverlayStyleError] = useState<string>();
  const [overlayReady, setOverlayReady] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState<string>();
  const [downloading, setDownloading] = useState(false);
  const [placingSuggestion, setPlacingSuggestion] = useState(false);
  const [suggestionMessage, setSuggestionMessage] = useState("");
  const [centerLatitude, setCenterLatitude] = useState("");
  const [centerLongitude, setCenterLongitude] = useState("");
  const [centerMessage, setCenterMessage] = useState("");
  const [placeQuery, setPlaceQuery] = useState("");
  const [placeCandidates, setPlaceCandidates] = useState<PlaceCandidate[]>([]);
  const [placeMessage, setPlaceMessage] = useState("");
  const [searchingPlace, setSearchingPlace] = useState(false);
  const [, setMapFrame] = useState(0);
  const suggestionStateRef = useRef({
    placingSuggestion,
    suggestionEditingEnabled,
    editingSuggestion,
    suggestionPins,
    historicTransform,
    historicWarp,
    historicWidth,
    historicHeight,
    onEditingSuggestionChange
  });
  suggestionStateRef.current = {
    placingSuggestion,
    suggestionEditingEnabled,
    editingSuggestion,
    suggestionPins,
    historicTransform,
    historicWarp,
    historicWidth,
    historicHeight,
    onEditingSuggestionChange
  };
  const basemapMessage = runtimeBasemapError ?? referenceBasemap.configurationNotice;
  const historicBounds: GeographicBounds | undefined =
    historicWarp && overlayCorners
      ? [
          [overlayCorners[3][0], overlayCorners[3][1]],
          [overlayCorners[1][0], overlayCorners[1][1]]
        ]
      : historicExtentBounds(
          historicTransform,
          historicWidth,
          historicDisplayHeight ?? historicHeight
        );
  const overlayCornersKey = showOverlay && overlayCorners ? JSON.stringify(overlayCorners) : "";
  const overlayWarpKey = showOverlay && historicWarp ? JSON.stringify(historicWarp) : "";
  const hasOverlayCoordinates = Boolean(overlayCornersKey);

  function startSuggestion(location: MapCoordinate) {
    const state = suggestionStateRef.current;
    if (!state.suggestionEditingEnabled || state.editingSuggestion) return;
    if (state.suggestionPins.length >= MAX_SUGGESTION_PINS) {
      setSuggestionMessage("The limit of 100 suggestion pins has been reached.");
      return;
    }
    let pixel: { x: number; y: number } | undefined;
    if (state.historicWarp) {
      pixel = inversePiecewiseWarp(state.historicWarp, toWebMercator(location));
    } else {
      const result = historicPixelFromMapCoordinate(
        state.historicTransform,
        location,
        state.historicWidth,
        state.historicHeight
      );
      pixel = result.ok ? result.pixel : undefined;
    }
    if (
      !pixel ||
      pixel.x < 0 ||
      pixel.x > state.historicWidth ||
      pixel.y < 0 ||
      pixel.y > state.historicHeight
    ) {
      setSuggestionMessage("Choose a location inside the historic image overlay.");
      return;
    }
    setSuggestionMessage("");
    state.onEditingSuggestionChange?.({
      id: crypto.randomUUID(),
      historicPixel: pixel,
      comment: "",
      scope: "area"
    });
  }

  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);

  useEffect(() => {
    allowMapPickRef.current = allowMapPick;
  }, [allowMapPick]);

  // Completing a historic/modern pair takes precedence over placing a note.
  useEffect(() => {
    if (comparisonMode && allowMapPick) {
      setPlacingSuggestion(false);
      setSuggestionMessage("");
    }
  }, [comparisonMode, allowMapPick]);

  useEffect(() => {
    if (removePointMode) {
      setPlacingSuggestion(false);
      setSuggestionMessage("");
    }
  }, [removePointMode]);

  useEffect(() => {
    pointDragEnabledRef.current = pointDragEnabled;
    onSelectPointRef.current = onSelectPoint;
    onMovePointRef.current = onMovePoint;
    if (!pointDragEnabled) cancelModernDragRef.current?.();
  }, [pointDragEnabled, onSelectPoint, onMovePoint]);

  useEffect(() => {
    comparisonDragSideRef.current = comparisonDragSide;
    comparisonDragEnabledRef.current = comparisonDragEnabled;
    historicTransformRef.current = historicTransform;
    comparisonPointDropRef.current = onComparisonPointDrop;
    if (!comparisonDragEnabled) cancelComparisonDragRef.current?.();
  }, [comparisonDragSide, comparisonDragEnabled, historicTransform, onComparisonPointDrop]);

  useEffect(() => {
    pointsRef.current = controlPoints;
    selectedComparisonIdRef.current = selectedComparisonId;
    movingPointIdRef.current = movingPointId;
    selectedPointIdRef.current = selectedPointId;
    updateControlPointSource(
      mapRef.current,
      controlPoints,
      selectedComparisonId,
      movingPointId ?? selectedPointId
    );
    pruneRoadCaptureFingerprintsRef.current?.(controlPoints);
    captureRoadsRef.current?.();
  }, [controlPoints, selectedComparisonId, movingPointId, selectedPointId]);

  useEffect(() => {
    captureRoadsRef.current?.();
  }, [roadCaptureContext]);

  useEffect(() => {
    residualVectorsRef.current = residualVectors;
    updateComparisonSource(mapRef.current, residualVectors, selectedComparisonId);
  }, [residualVectors, selectedComparisonId]);

  useEffect(() => {
    const source = mapRef.current?.getSource(suggestionLinkSourceId) as
      maplibregl.GeoJSONSource | undefined;
    source?.setData(suggestionLinkGeoJson(suggestionPins, historicTransform, historicWarp));
  }, [suggestionPins, historicTransform, historicWarp]);

  useEffect(() => {
    if (!comparisonMode || !selectedComparisonId) return;
    const vector = residualVectorsRef.current.find((item) => item.id === selectedComparisonId);
    if (vector && mapRef.current) {
      mapRef.current.easeTo({ center: vector.observed, duration: 250 });
    }
  }, [comparisonMode, selectedComparisonId]);

  useEffect(() => {
    if (!findingFocus) return;
    if (!comparisonMode && findingFocus.finding.target.kind === "point") {
      const pointId = findingFocus.finding.target.pointId;
      const location = pointsRef.current.find((point) => point.id === pointId)?.modernLocation;
      if (location && Number.isFinite(location.longitude) && Number.isFinite(location.latitude)) {
        mapRef.current?.jumpTo({ center: [location.longitude, location.latitude] });
        return;
      }
    }
    if (!historicTransformRef.current && !historicWarpRef.current) return;
    const pixel = findingHistoricPixel(findingFocus.finding, pointsRef.current);
    if (!pixel) return;
    const projected = projectHistoricPixel(
      pixel,
      historicTransformRef.current,
      historicWarpRef.current
    );
    if (!projected) return;
    const location = fromWebMercator(projected);
    if (Number.isFinite(location.longitude) && Number.isFinite(location.latitude))
      mapRef.current?.jumpTo({ center: [location.longitude, location.latitude] });
  }, [comparisonMode, findingFocus]);

  useEffect(() => {
    showOverlayRef.current = showOverlay;
    overlayOpacityRef.current = overlayOpacity;
    updateOverlay(mapRef.current, showOverlay, overlayOpacity);
  }, [showOverlay, overlayOpacity]);

  useEffect(() => {
    overlayStyleRef.current = overlayStyle;
    restyleOverlayRef.current?.(overlayStyle);
  }, [overlayStyle]);

  useEffect(() => {
    if (!containerRef.current) {
      return undefined;
    }
    const coordinates = overlayCornersKey
      ? (JSON.parse(overlayCornersKey) as HistoricOverlayCorners)
      : undefined;
    setOverlayResolutionNotice(undefined);
    setOverlayStyleError(undefined);
    setOverlayReady(false);
    setDownloadMessage(undefined);
    setOverlayError(
      showOverlay && !coordinates
        ? "The overlay appears when at least three enabled, non-collinear fit points have valid coordinates."
        : undefined
    );
    let disposed = false;
    let cancelOverlayLoad: (() => void) | undefined;

    const savedCamera = cameraForMap(savedCameraRef.current, mapId);
    const map = new maplibregl.Map({
      container: containerRef.current,
      center: savedCamera?.center ?? [initialView?.longitude ?? 0, initialView?.latitude ?? 20],
      zoom: savedCamera?.zoom ?? initialView?.zoom ?? 1.5,
      bearing: savedCamera?.bearing ?? 0,
      pitch: savedCamera?.pitch ?? 0,
      style: referenceBasemap.style,
      canvasContextAttributes: { preserveDrawingBuffer: showOverlay }
    });
    mapRef.current = map;
    const priorCaptures = new Map<string, RoadCaptureFingerprintEntry>();
    pruneRoadCaptureFingerprintsRef.current = (points) =>
      pruneRoadCaptureFingerprints(priorCaptures, points);
    const captureRoads = () => {
      const input = roadCaptureInputRef.current;
      if (disposed || !input.mapId || !input.roadCaptureContext || !input.onRoadCandidateCapture)
        return;
      try {
        const snapshots = captureRoadCandidates(
          map as unknown as RoadCaptureMap,
          input.mapId,
          pointsRef.current,
          referenceBasemap.style === DEFAULT_REFERENCE_STYLE_URL
        );
        for (const snapshot of snapshots) {
          // Ignore observation time when checking whether the evidence changed.
          const fingerprint = roadCaptureFingerprint(snapshot, input.roadCaptureContext);
          if (priorCaptures.get(snapshot.pointId)?.fingerprint === fingerprint) continue;
          priorCaptures.set(snapshot.pointId, {
            longitude: snapshot.longitude,
            latitude: snapshot.latitude,
            fingerprint
          });
          input.onRoadCandidateCapture(snapshot, input.roadCaptureContext);
        }
      } catch {
        // Basemap tiles or browser resources may be unavailable. The handoff
        // marks these points unavailable instead of claiming empty roads.
      }
    };
    captureRoadsRef.current = captureRoads;
    map.on("idle", captureRoads);
    const updateSuggestionPositions = () => setMapFrame((frame) => frame + 1);
    map.on("move", updateSuggestionPositions);
    map.on("resize", updateSuggestionPositions);
    updateSuggestionPositions();
    map.addControl(new maplibregl.NavigationControl(), "top-right");

    const removeComparisonDrag = comparisonMode
      ? installComparisonDrag({
          map,
          getSide: () => comparisonDragSideRef.current,
          isEnabled: () =>
            comparisonDragEnabledRef.current &&
            !allowMapPickRef.current &&
            !suggestionStateRef.current.placingSuggestion &&
            !suggestionStateRef.current.editingSuggestion,
          getTransform: () => historicTransformRef.current,
          getPoints: () => pointsRef.current,
          getVectors: () => residualVectorsRef.current,
          getSelectedId: () => selectedComparisonIdRef.current,
          onSelect: (id) => onSelectPointRef.current?.(id),
          onDrop: (id, side, location, transform) =>
            comparisonPointDropRef.current?.(id, side, location, transform)
        })
      : undefined;
    cancelComparisonDragRef.current = removeComparisonDrag?.cancel;
    const removeModernDrag =
      (!comparisonMode && !showOverlay) || (comparisonMode && showOverlay)
        ? installModernPointDrag({
            map,
            // Before the first affine fit, comparison vectors do not exist.
            // Keep existing modern markers editable until a fit is available.
            isEnabled: () =>
              pointDragEnabledRef.current &&
              (!comparisonMode ||
                (!historicTransformRef.current &&
                  !allowMapPickRef.current &&
                  !suggestionStateRef.current.placingSuggestion &&
                  !suggestionStateRef.current.editingSuggestion)),
            getPoints: () => pointsRef.current,
            getSelectedId: () => selectedPointIdRef.current,
            onSelect: (id) => onSelectPointRef.current?.(id),
            onDrop: (id, location) => onMovePointRef.current?.(id, location),
            onPreview: (points, selectedId, movingId) =>
              updateControlPointSource(map, points, undefined, movingId ?? selectedId)
          })
        : undefined;
    cancelModernDragRef.current = removeModernDrag?.cancel;

    const handleMapError = () => {
      setRuntimeBasemapError(
        "The reference basemap could not be loaded. Check its provider settings and use an approved reference source."
      );
      if (showOverlay) {
        setOverlayError(
          "The map reported an error while rendering. Check the overlay before relying on it."
        );
      }
    };
    map.on("error", handleMapError);

    // Local bitmap digits make labels independent of the configured basemap's
    // glyph server, including raster basemaps that have no font resources.
    map.on("styleimagemissing", (event) => {
      const match = /^point-number-([1-9][0-9]*)$/.exec(event.id);
      if (!match || map.hasImage(event.id)) return;
      map.addImage(event.id, pointNumberImage(match[1]));
    });

    map.on("load", () => {
      map.addSource(sourceId, {
        type: "geojson",
        data: controlPointGeoJson(
          pointsRef.current,
          selectedComparisonIdRef.current,
          movingPointIdRef.current ?? selectedPointIdRef.current
        )
      });
      map.addSource(comparisonSourceId, {
        type: "geojson",
        data: comparisonGeoJson(residualVectorsRef.current, selectedComparisonIdRef.current)
      });
      if (showOverlay) {
        map.addSource(suggestionLinkSourceId, {
          type: "geojson",
          data: suggestionLinkGeoJson(
            suggestionStateRef.current.suggestionPins,
            suggestionStateRef.current.historicTransform,
            suggestionStateRef.current.historicWarp
          )
        });
      }
      map.addLayer({
        id: comparisonLineLayerId,
        type: "line",
        source: comparisonSourceId,
        filter: ["==", ["geometry-type"], "LineString"],
        layout: { visibility: comparisonMode ? "visible" : "none" },
        paint: {
          "line-color": ["match", ["get", "role"], "fit", "#0d6e68", "#b84a25"],
          "line-width": ["case", ["boolean", ["get", "selected"], false], 4, 2],
          "line-dasharray": [2, 1]
        }
      });
      map.addLayer({
        id: comparisonPredictedLayerId,
        type: "circle",
        source: comparisonSourceId,
        filter: ["==", ["geometry-type"], "Point"],
        layout: { visibility: comparisonMode ? "visible" : "none" },
        paint: {
          "circle-radius": ["case", ["boolean", ["get", "selected"], false], 17, 12],
          "circle-color": "#ffffff",
          "circle-opacity": 0,
          "circle-stroke-color": [
            "case",
            ["boolean", ["get", "moving"], false],
            "#db9100",
            ["match", ["get", "role"], "fit", "#0d6e68", "#b84a25"]
          ],
          "circle-stroke-width": [
            "case",
            ["boolean", ["get", "moving"], false],
            6,
            ["boolean", ["get", "selected"], false],
            4,
            2
          ]
        }
      });
      if (showOverlay) {
        map.addLayer({
          id: suggestionLinkOutlineId,
          type: "line",
          source: suggestionLinkSourceId,
          paint: { "line-color": "#ffffff", "line-width": 5, "line-opacity": 0.9 }
        });
        map.addLayer({
          id: suggestionLinkLayerId,
          type: "line",
          source: suggestionLinkSourceId,
          paint: { "line-color": "#165ca8", "line-width": 2.5 }
        });
      }
      map.addLayer({
        id: "moving-control-point-highlight",
        type: "circle",
        source: sourceId,
        filter: ["==", ["get", "moving"], true],
        paint: {
          "circle-radius": 17,
          "circle-color": "#ffce47",
          "circle-opacity": 0.65,
          "circle-stroke-color": "#7c4a00",
          "circle-stroke-width": 2
        }
      });
      map.addLayer({
        id: sourceId,
        type: "circle",
        source: sourceId,
        paint: {
          "circle-radius": ["case", ["boolean", ["get", "selected"], false], 10, 8],
          "circle-color": ["match", ["get", "role"], "fit", "#0d6e68", "#b84a25"],
          "circle-opacity": ["case", ["boolean", ["get", "enabled"], false], 1, 0.55],
          "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 4, 2],
          "circle-stroke-color": "#ffffff"
        }
      });
      map.addLayer({
        id: "control-point-numbers",
        type: "symbol",
        source: sourceId,
        layout: {
          "icon-image": ["concat", "point-number-", ["to-string", ["get", "number"]]],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-rotation-alignment": "viewport"
        }
      });
      updateControlPointSource(
        map,
        pointsRef.current,
        selectedComparisonIdRef.current,
        movingPointIdRef.current ?? selectedPointIdRef.current
      );
      updateComparisonSource(map, residualVectorsRef.current, selectedComparisonIdRef.current);
      if (comparisonMode) {
        const selected = residualVectorsRef.current.find(
          (item) => item.id === selectedComparisonIdRef.current
        );
        if (!savedCamera && selected) {
          map.jumpTo({ center: selected.observed });
        } else if (!savedCamera && historicBounds) {
          map.fitBounds(historicBounds, { padding: 16, maxZoom: 18, duration: 0 });
        }
        const focus = findingFocusRef.current;
        const transform = historicTransformRef.current;
        const pixel = focus ? findingHistoricPixel(focus.finding, pointsRef.current) : undefined;
        const projected = pixel
          ? projectHistoricPixel(pixel, transform, historicWarpRef.current)
          : undefined;
        if (!savedCamera && projected) {
          const location = fromWebMercator(projected);
          if (Number.isFinite(location.longitude) && Number.isFinite(location.latitude))
            map.jumpTo({ center: [location.longitude, location.latitude] });
        }
      }
      if (showOverlay && coordinates) {
        cancelOverlayLoad = addHistoricOverlay(
          map,
          historicImageUrl,
          historicDisplayHeight,
          historicWarp,
          () => overlayCornersRef.current ?? coordinates,
          () => overlayStyleRef.current,
          () => ({ visible: showOverlayRef.current, opacity: overlayOpacityRef.current }),
          (restyle) => {
            if (!disposed) {
              restyleOverlayRef.current = (style) => {
                restyle(style);
                updateOverlay(map, showOverlayRef.current, overlayOpacityRef.current);
              };
            }
          },
          (message) => {
            if (!disposed) setOverlayStyleError(message);
          },
          (reducedResolution) => {
            if (disposed) return;
            setOverlayReady(true);
            if (reducedResolution) {
              setOverlayResolutionNotice(
                "The overlay preview was reduced in resolution to fit this device; the saved source and point coordinates are unchanged."
              );
            }
            updateOverlay(map, showOverlayRef.current, overlayOpacityRef.current);
            const latestCoordinates = overlayCornersRef.current ?? coordinates;
            const longitudes = latestCoordinates.map(([longitude]) => longitude);
            const latitudes = latestCoordinates.map(([, latitude]) => latitude);
            if (!savedCamera)
              map.fitBounds(
                [
                  [Math.min(...longitudes), Math.min(...latitudes)],
                  [Math.max(...longitudes), Math.max(...latitudes)]
                ],
                { padding: 16, maxZoom: 18, duration: 0 }
              );
          },
          () => {
            if (!disposed)
              setOverlayError(
                "The historic image could not be loaded for the overlay. Reopen the review copy and try again."
              );
          }
        );
      }
    });

    map.on("click", (event) => {
      if (removalStateRef.current.removePointMode) {
        const hits: { id: string; distance: number }[] = [];
        const bounds: [[number, number], [number, number]] = [
          [event.point.x - 4, event.point.y - 4],
          [event.point.x + 4, event.point.y + 4]
        ];
        for (const layer of [sourceId, ...(comparisonMode ? [comparisonPredictedLayerId] : [])]) {
          if (!map.getLayer(layer)) continue;
          for (const feature of map.queryRenderedFeatures(bounds, { layers: [layer] })) {
            const id = feature.properties?.id;
            if (typeof id !== "string" || feature.geometry.type !== "Point") continue;
            const position = map.project(feature.geometry.coordinates as [number, number]);
            const fromCenter = Math.hypot(event.point.x - position.x, event.point.y - position.y);
            const selected = id === selectedComparisonIdRef.current;
            const radius = layer === sourceId ? (selected ? 10 : 8) : selected ? 17 : 12;
            const distance =
              layer === sourceId ? Math.max(0, fromCenter - radius) : Math.abs(fromCenter - radius);
            if (distance <= 6) hits.push({ id, distance });
          }
        }
        const result = findRemovalPoint(hits);
        if (result.status === "found") removalStateRef.current.onRemovePoint?.(result.id);
        if (result.status === "ambiguous") removalStateRef.current.onRemovePointAmbiguous?.();
        return;
      }
      const action = modernMapClickAction({
        comparisonMode,
        showOverlay,
        allowMapPick: allowMapPickRef.current,
        placingSuggestion: suggestionStateRef.current.placingSuggestion,
        markerHit: Boolean(removeModernDrag?.isMarkerAt([event.point.x, event.point.y]))
      });
      if (action === "suggestion") {
        startSuggestion({
          longitude: event.lngLat.wrap().lng,
          latitude: event.lngLat.lat,
          crs: "EPSG:4326"
        });
        return;
      }
      if (action !== "point") return;
      const location = event.lngLat.wrap();
      onPickRef.current({
        longitude: location.lng,
        latitude: location.lat,
        crs: "EPSG:4326"
      });
    });

    return () => {
      if (mapId) {
        const center = map.getCenter();
        savedCameraRef.current = {
          mapId,
          center: [center.lng, center.lat],
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          pitch: map.getPitch()
        };
      }
      disposed = true;
      captureRoadsRef.current = undefined;
      pruneRoadCaptureFingerprintsRef.current = undefined;
      map.off("idle", captureRoads);
      cancelComparisonDragRef.current = undefined;
      cancelModernDragRef.current = undefined;
      removeComparisonDrag?.dispose();
      removeModernDrag?.dispose();
      restyleOverlayRef.current = undefined;
      cancelOverlayLoad?.();
      map.off("error", handleMapError);
      map.off("move", updateSuggestionPositions);
      map.off("resize", updateSuggestionPositions);
      map.remove();
      mapRef.current = null;
    };
  }, [
    historicImageUrl,
    historicDisplayHeight,
    overlayWarpKey,
    mapId,
    initialView?.latitude,
    initialView?.longitude,
    initialView?.zoom,
    hasOverlayCoordinates,
    showOverlay,
    comparisonMode
  ]);

  // Point drags change the affine fit frequently. Updating the image source
  // keeps the map camera, interaction mode, and loaded basemap intact.
  useEffect(() => {
    if (showOverlay && overlayCorners) {
      syncHistoricOverlayCoordinates(mapRef.current, overlayCorners);
    }
  }, [showOverlay, overlayCornersKey]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return undefined;
    }

    let animationFrame: number | undefined;
    const queueResize = () => {
      if (animationFrame !== undefined) {
        window.cancelAnimationFrame(animationFrame);
      }
      animationFrame = window.requestAnimationFrame(() => {
        mapRef.current?.resize();
      });
    };
    const observer = new ResizeObserver(queueResize);
    observer.observe(container);
    queueResize();

    return () => {
      observer.disconnect();
      if (animationFrame !== undefined) {
        window.cancelAnimationFrame(animationFrame);
      }
    };
  }, []);

  async function downloadOverlayImage() {
    const map = mapRef.current;
    const container = containerRef.current;
    if (!map || !container || !overlayReady || overlayError || !map.getLayer(overlayLayerId)) {
      setDownloadMessage("The overlay is not ready. Check for errors and try again.");
      return;
    }
    setDownloading(true);
    setDownloadMessage(undefined);
    try {
      const blob = await createOverlaySnapshot(map, container, overlayLayerId, overlaySourceId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "georeference-overlay-draft.png";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloadMessage("PNG downloaded. It shows the current view as a provisional preview.");
    } catch (error) {
      setDownloadMessage(
        error instanceof Error ? error.message : "The overlay image could not be downloaded."
      );
    } finally {
      setDownloading(false);
    }
  }

  function pixelPosition(pixel: { x: number; y: number }) {
    if (
      (!showOverlay && !comparisonMode) ||
      (!historicTransform && !historicWarp) ||
      !mapRef.current
    )
      return undefined;
    const projected = projectHistoricPixel(pixel, historicTransform, historicWarp);
    if (!projected) return undefined;
    const location = fromWebMercator(projected);
    if (!Number.isFinite(location.longitude) || !Number.isFinite(location.latitude))
      return undefined;
    return mapRef.current.project([location.longitude, location.latitude]);
  }

  function pinPosition(pin: SuggestionPin) {
    return pixelPosition(pin.historicPixel);
  }

  const visibleAiFindings = aiFindings.slice(0, 100);
  const comparisonFindings = [
    ...visibleAiFindings.map((finding, index) => ({
      finding,
      label: `A${index + 1}`,
      description: `AI finding ${index + 1}`,
      reviewer: false
    })),
    ...reviewerFindings.slice(0, 100).map((finding) => ({
      finding,
      label: `R${finding.reviewerPinNumber}`,
      description: `Reviewer pin ${finding.reviewerPinNumber}`,
      reviewer: true
    }))
  ];
  const editorPoint = editingSuggestion ? pinPosition(editingSuggestion) : undefined;
  const stageWidth = stageRef.current?.clientWidth ?? 300;
  const stageHeight = stageRef.current?.clientHeight ?? 300;
  const editorWidth = Math.min(288, Math.max(120, stageWidth - 16));
  const editorLeft = editorPoint
    ? Math.max(0, Math.min(editorPoint.x + 14, stageWidth - editorWidth - 4))
    : 0;
  const editorTop = editorPoint
    ? Math.max(0, Math.min(editorPoint.y + 14, stageHeight - Math.min(stageHeight, 300)))
    : 0;

  const suggestionList = (
    <aside className="overlay-suggestion-sidebar" aria-label="Map suggestions">
      {suggestionPins.length > 0 ? (
        <>
          {suggestionListTarget === undefined ? <h3>Map suggestions</h3> : null}
          <ol className="overlay-suggestion-list" aria-label="Saved suggestions">
            {suggestionPins.map((pin, index) => (
              <li key={pin.id} className="suggestion-sidebar-entry">
                <button
                  type="button"
                  className="overlay-suggestion-item"
                  disabled={!suggestionEditingEnabled || Boolean(editingSuggestion)}
                  onClick={() => {
                    const projected = projectHistoricPixel(
                      pin.historicPixel,
                      historicTransform,
                      historicWarp
                    );
                    const location = projected ? fromWebMercator(projected) : undefined;
                    if (
                      location &&
                      Number.isFinite(location.longitude) &&
                      Number.isFinite(location.latitude)
                    ) {
                      mapRef.current?.jumpTo({
                        center: [location.longitude, location.latitude]
                      });
                    }
                    onEditingSuggestionChange?.({ ...pin });
                  }}
                >
                  <span className="overlay-suggestion-number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>
                    <strong>
                      Suggestion {index + 1} · {pin.scope === "map" ? "Entire map" : "Small area"}
                    </strong>
                    {pin.requestLocalWarp ? (
                      <span className="overlay-suggestion-comment">
                        Local warp assessment requested
                      </span>
                    ) : null}
                    <span className="overlay-suggestion-comment">{pin.comment}</span>
                  </span>
                </button>
                {suggestionPins.length > 1 ? (
                  <div className="suggestion-link-controls">
                    <select
                      aria-label={`Connect suggestion ${index + 1} to another suggestion`}
                      value=""
                      disabled={
                        !suggestionEditingEnabled ||
                        Boolean(editingSuggestion) ||
                        !onSetSuggestionLink ||
                        suggestionPins.every(
                          (other) => other.id === pin.id || pin.linkedPinIds?.includes(other.id)
                        )
                      }
                      onChange={(event) => {
                        if (event.currentTarget.value)
                          onSetSuggestionLink?.(pin.id, event.currentTarget.value, true);
                      }}
                    >
                      <option value="">Connect to…</option>
                      {suggestionPins.map((other, otherIndex) =>
                        other.id !== pin.id && !pin.linkedPinIds?.includes(other.id) ? (
                          <option key={other.id} value={other.id}>
                            Suggestion {otherIndex + 1}
                          </option>
                        ) : null
                      )}
                    </select>
                    {(pin.linkedPinIds ?? []).map((linkedId) => {
                      const linkedIndex = suggestionPins.findIndex((item) => item.id === linkedId);
                      if (linkedIndex < 0) return null;
                      return (
                        <div className="suggestion-link-entry" key={linkedId}>
                          <span>Connected to {linkedIndex + 1}</span>
                          <button
                            type="button"
                            aria-label={`Disconnect suggestion ${index + 1} from suggestion ${linkedIndex + 1}`}
                            disabled={
                              !suggestionEditingEnabled ||
                              Boolean(editingSuggestion) ||
                              !onSetSuggestionLink
                            }
                            onClick={() => onSetSuggestionLink?.(pin.id, linkedId, false)}
                          >
                            Unlink
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="panel-note">No map suggestions yet.</p>
      )}
    </aside>
  );

  return (
    <section className="map-pane modern-pane" aria-label="Modern reference map">
      <div className="pane-heading">
        <div>
          <p className="eyebrow">
            {comparisonMode ? "Point comparison" : "Step 2 · modern reference"}
          </p>
          <h2>
            {comparisonMode && showOverlay
              ? "Historic overlay and point comparison"
              : comparisonMode
                ? "Predicted and selected locations"
                : "Current map layers"}
          </h2>
        </div>
        <span className="source-badge">{referenceBasemap.displayName}</span>
      </div>
      <div className="modern-map-description">
        <p className="pane-instruction">
          {comparisonMode
            ? allowMapPick
              ? "Choose the matching location on the modern map to complete the point edit."
              : !historicTransform
                ? "Select a landmark on the historic scan, then choose its modern counterpart here. Existing modern points can be moved before a fit is available."
                : "Drag a hollow ring to move its historic point, or a solid circle to move its modern point. The fit updates after release. For ambiguous overlaps, use the sidebar preference."
            : pointDragEnabled
              ? "Choose the same landmark. Click or drag an existing marker to select or move its modern position."
              : "Choose the same landmark. This reference map is for orientation; authoritative municipal layers belong here before publication."}
        </p>
        {basemapMessage ? (
          <p className="basemap-alert" role="alert">
            {basemapMessage}
          </p>
        ) : null}
        {overlayError ? (
          <p className="basemap-alert" role="alert">
            {overlayError}
          </p>
        ) : null}
        {overlayStyleError ? (
          <p className="basemap-alert" role="alert">
            {overlayStyleError}
          </p>
        ) : null}
        {overlayResolutionNotice ? <p className="panel-note">{overlayResolutionNotice}</p> : null}
      </div>
      <div className="modern-map-toolbar-spacer">
        {!comparisonMode || showOverlay ? (
          <details className="modern-location-control">
            <summary>Find a modern location</summary>
            <p className="panel-note">
              Search sends the place name to the{" "}
              <a
                href="https://github.com/komoot/photon#demo-server"
                target="_blank"
                rel="noreferrer"
              >
                Photon public demo
              </a>{" "}
              using{" "}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
                OpenStreetMap data
              </a>
              . Use only for occasional searches; the service may be unavailable. Choose a result to
              center the map, then verify the location.
            </p>
            <form
              className="modern-location-fields"
              onSubmit={async (event) => {
                event.preventDefault();
                const query = placeQuery.trim();
                setPlaceCandidates([]);
                if (query.length < 3 || query.length > 100) {
                  setPlaceMessage("Enter a place name between 3 and 100 characters.");
                  return;
                }
                setSearchingPlace(true);
                setPlaceMessage("");
                const sequence = ++placeSearchSequenceRef.current;
                const controller = new AbortController();
                const timeout = window.setTimeout(() => controller.abort(), 10000);
                try {
                  const params = new URLSearchParams({ q: query, limit: "5", lang: "en" });
                  const response = await fetch(`https://photon.komoot.io/api/?${params}`, {
                    signal: controller.signal,
                    credentials: "omit",
                    referrerPolicy: "no-referrer"
                  });
                  if (!response.ok) throw new Error("Place search failed.");
                  const body = await response.text();
                  if (body.length > 256_000) throw new Error("Place response was too large.");
                  const candidates = parsePlaceCandidates(JSON.parse(body) as unknown);
                  if (sequence !== placeSearchSequenceRef.current) return;
                  setPlaceCandidates(candidates);
                  setPlaceMessage(
                    candidates.length
                      ? "Choose a matching place below."
                      : "No places found. Try another name or enter coordinates below."
                  );
                } catch {
                  if (sequence === placeSearchSequenceRef.current)
                    setPlaceMessage(
                      "Place search is unavailable. Try again later or enter coordinates below."
                    );
                } finally {
                  window.clearTimeout(timeout);
                  setSearchingPlace(false);
                }
              }}
            >
              <label>
                City or place
                <input
                  value={placeQuery}
                  onChange={(event) => {
                    placeSearchSequenceRef.current++;
                    setPlaceQuery(event.target.value);
                    setPlaceCandidates([]);
                    setPlaceMessage("");
                  }}
                  maxLength={100}
                  placeholder="City, state or country"
                />
              </label>
              <button className="text-button" disabled={searchingPlace} type="submit">
                {searchingPlace ? "Searching…" : "Search"}
              </button>
            </form>
            {placeMessage ? (
              <p className="panel-note" role="status">
                {placeMessage}
              </p>
            ) : null}
            {placeCandidates.length ? (
              <ul className="modern-place-results" aria-label="Matching places">
                {placeCandidates.map((candidate, index) => (
                  <li key={`${candidate.longitude},${candidate.latitude},${index}`}>
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => {
                        const map = mapRef.current;
                        if (!map) {
                          setPlaceMessage("The reference map is not ready yet.");
                          return;
                        }
                        map.jumpTo({ center: [candidate.longitude, candidate.latitude], zoom: 12 });
                        setPlaceMessage(
                          "Modern map centered. Verify the location before choosing landmarks."
                        );
                      }}
                    >
                      {candidate.label}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="panel-note">
              Or enter approximate coordinates in decimal degrees. Centering the map does not align
              the historic image.
            </p>
            <form
              className="modern-location-fields"
              onSubmit={(event) => {
                event.preventDefault();
                const latitude = Number(centerLatitude);
                const longitude = Number(centerLongitude);
                if (
                  !centerLatitude.trim() ||
                  !centerLongitude.trim() ||
                  !Number.isFinite(latitude) ||
                  !Number.isFinite(longitude) ||
                  Math.abs(latitude) > 85.0511287798 ||
                  Math.abs(longitude) > 180
                ) {
                  setCenterMessage(
                    "Enter a latitude from -85.0511287798 to 85.0511287798 and a longitude from -180 to 180."
                  );
                  return;
                }
                const map = mapRef.current;
                if (!map) {
                  setCenterMessage("The reference map is not ready yet.");
                  return;
                }
                map.jumpTo({ center: [longitude, latitude], zoom: Math.max(map.getZoom(), 12) });
                setCenterMessage(
                  "Modern map centered. Verify the location before choosing landmarks."
                );
              }}
            >
              <label>
                Latitude
                <input
                  value={centerLatitude}
                  onChange={(event) => setCenterLatitude(event.target.value)}
                  inputMode="decimal"
                  placeholder="42.9"
                />
              </label>
              <label>
                Longitude
                <input
                  value={centerLongitude}
                  onChange={(event) => setCenterLongitude(event.target.value)}
                  inputMode="decimal"
                  placeholder="-85.6"
                />
              </label>
              <button className="text-button" type="submit">
                Go
              </button>
            </form>
            {centerMessage ? (
              <p className="panel-note" role="status">
                {centerMessage}
              </p>
            ) : null}
          </details>
        ) : null}
        <button
          className="text-button historic-extent-button"
          disabled={!historicBounds}
          onClick={() => {
            if (historicBounds) {
              mapRef.current?.fitBounds(historicBounds, { padding: 16, maxZoom: 18 });
            }
          }}
          title="Fits the reference view to the full historic sheet using the current provisional fit. At least three usable fit points are required."
          type="button"
        >
          Show approximate historic extent
        </button>
        <p className="panel-note">
          {historicBounds
            ? "Uses the current provisional fit; verify it with independent check points."
            : "Available after at least three non-collinear fit points produce a usable estimate."}
        </p>
        {toolbarContent}
        {showOverlay ? (
          <>
            <button
              className="text-button"
              disabled={!overlayReady || downloading || Boolean(overlayError)}
              onClick={() => void downloadOverlayImage()}
              type="button"
            >
              {downloading ? "Preparing PNG…" : "Download overlay PNG"}
            </button>
            <p className="panel-note">
              Downloads the current view for visual review. It is not a georeferenced or editable
              map file.
            </p>
            {downloadMessage ? (
              <p className="panel-note" role="status">
                {downloadMessage}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      <div
        className={
          showOverlay && suggestionPins.length > 0 && suggestionListTarget === undefined
            ? "overlay-map-layout"
            : undefined
        }
      >
        {suggestionListTarget
          ? createPortal(suggestionList, suggestionListTarget)
          : suggestionListTarget === undefined && showOverlay && suggestionPins.length > 0
            ? suggestionList
            : null}
        <div
          className="modern-map-stage"
          ref={stageRef}
          style={{ aspectRatio: viewportAspectRatio, position: "relative", overflow: "hidden" }}
        >
          <div
            ref={containerRef}
            className={showOverlay && placingSuggestion ? "suggestion-placement-active" : undefined}
            style={{ position: "absolute", inset: 0 }}
          />
          {showOverlay || mapOverlayToolbar ? (
            <div className="overlay-pin-toolbar">
              {showOverlay ? (
                <button
                  type="button"
                  className="overlay-pin-toggle"
                  aria-label="Place suggestion pins"
                  aria-pressed={placingSuggestion}
                  aria-keyshortcuts="Shift+Enter"
                  title="Toggle pin placement, then click the historic map. Press Shift+Enter to pin the map center."
                  disabled={
                    !suggestionEditingEnabled ||
                    (!historicTransform && !historicWarp) ||
                    !overlayReady ||
                    (comparisonMode && allowMapPick) ||
                    Boolean(editingSuggestion)
                  }
                  onClick={() => {
                    setSuggestionMessage("");
                    setPlacingSuggestion((value) => !value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || !event.shiftKey) return;
                    event.preventDefault();
                    const center = mapRef.current?.getCenter().wrap();
                    if (center)
                      startSuggestion({
                        longitude: center.lng,
                        latitude: center.lat,
                        crs: "EPSG:4326"
                      });
                  }}
                >
                  Pin
                </button>
              ) : null}
              {mapOverlayToolbar}
              {suggestionMessage ? (
                <p className="overlay-pin-message" role="status">
                  {suggestionMessage}
                </p>
              ) : null}
            </div>
          ) : null}
          {comparisonMode
            ? comparisonFindings.map(({ finding, label, description, reviewer }) => {
                const pixel = findingHistoricPixel(finding, controlPoints);
                const position = pixel ? pixelPosition(pixel) : undefined;
                if (!position) return null;
                return (
                  <button
                    key={finding.id}
                    type="button"
                    className={reviewer ? "ai-finding-pin reviewer-finding-pin" : "ai-finding-pin"}
                    style={{
                      left: position.x,
                      top: position.y,
                      pointerEvents: comparisonMode && allowMapPick ? "none" : undefined
                    }}
                    aria-label={`Show ${description}`}
                    aria-pressed={findingFocus?.finding.id === finding.id}
                    title={description}
                    onClick={() => onSelectAiFinding?.(finding)}
                  >
                    {label}
                  </button>
                );
              })
            : null}
          {showOverlay
            ? suggestionPins.map((pin, index) => {
                const position = pinPosition(pin);
                if (!position) return null;
                return (
                  <button
                    key={pin.id}
                    type="button"
                    className="suggestion-pin"
                    style={{
                      left: position.x,
                      top: position.y,
                      pointerEvents: comparisonMode && allowMapPick ? "none" : undefined
                    }}
                    aria-label={`Edit suggestion pin ${index + 1}`}
                    title={`Suggestion ${index + 1}`}
                    disabled={
                      !suggestionEditingEnabled ||
                      Boolean(editingSuggestion && editingSuggestion.id !== pin.id)
                    }
                    onClick={() => onEditingSuggestionChange?.({ ...pin })}
                  >
                    {index + 1}
                  </button>
                );
              })
            : null}
          {showOverlay &&
          editingSuggestion &&
          editorPoint &&
          !suggestionPins.some((pin) => pin.id === editingSuggestion.id) ? (
            <span
              className="suggestion-pin"
              aria-hidden="true"
              style={{ left: editorPoint.x, top: editorPoint.y }}
            >
              {suggestionPins.length + 1}
            </span>
          ) : null}
          {showOverlay && editingSuggestion && editorPoint ? (
            <div
              className="suggestion-editor"
              style={{
                left: editorLeft,
                top: editorTop,
                width: editorWidth,
                maxHeight: Math.max(80, stageHeight - editorTop - 4)
              }}
            >
              <label htmlFor="overlay-suggestion-scope">Scope</label>
              <select
                id="overlay-suggestion-scope"
                value={editingSuggestion.scope ?? "area"}
                onChange={(event) =>
                  onEditingSuggestionChange?.({
                    ...editingSuggestion,
                    scope: event.currentTarget.value === "map" ? "map" : "area",
                    ...(event.currentTarget.value === "map" ? { requestLocalWarp: false } : {})
                  })
                }
              >
                <option value="area">Small area</option>
                <option value="map">Entire map</option>
              </select>
              {editingSuggestion.scope === "map" ? (
                <p className="panel-note">
                  The pin is an editing anchor; this suggestion concerns the entire map.
                </p>
              ) : null}
              {editingSuggestion.scope !== "map" ? (
                <>
                  <label className="suggestion-warp-request">
                    <input
                      type="checkbox"
                      checked={editingSuggestion.requestLocalWarp === true}
                      onChange={(event) =>
                        onEditingSuggestionChange?.({
                          ...editingSuggestion,
                          requestLocalWarp: event.currentTarget.checked
                        })
                      }
                    />
                    Ask Codex to assess a local warp here
                  </label>
                  {editingSuggestion.requestLocalWarp ? (
                    <p className="panel-note">
                      This pin marks an approximate area to investigate; it does not define a warp
                      boundary or approve a change.
                    </p>
                  ) : null}
                </>
              ) : null}
              <label htmlFor="overlay-suggestion-comment">Suggestion</label>
              <textarea
                id="overlay-suggestion-comment"
                maxLength={2000}
                autoFocus
                value={editingSuggestion.comment}
                onChange={(event) =>
                  onEditingSuggestionChange?.({ ...editingSuggestion, comment: event.target.value })
                }
              />
              <div className="suggestion-editor-actions">
                {suggestionPins.some((pin) => pin.id === editingSuggestion.id) ? (
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteSuggestion?.(editingSuggestion.id);
                      onEditingSuggestionChange?.(undefined);
                    }}
                  >
                    Delete
                  </button>
                ) : null}
                <button type="button" onClick={() => onEditingSuggestionChange?.(undefined)}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!editingSuggestion.comment.trim()}
                  onClick={() => {
                    onSaveSuggestion?.({
                      ...editingSuggestion,
                      comment: editingSuggestion.comment.trim()
                    });
                    onEditingSuggestionChange?.(undefined);
                  }}
                >
                  Save
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <div className="pane-footer">
        <span>Green = fit point (builds transform)</span>
        <span>Orange = independent check (separate numbering)</span>
        {showOverlay ? <span>Blue = map suggestion</span> : null}
      </div>
    </section>
  );
}

/** Refuse ambiguous overlapping pairs instead of deleting an arbitrary one. */
export function findRemovalPoint(
  candidates: { id: string; distance: number }[]
): { status: "found"; id: string } | { status: "ambiguous" | "none" } {
  const best = new Map<string, number>();
  for (const { id, distance } of candidates) {
    if (!id || !Number.isFinite(distance) || distance < 0) continue;
    best.set(id, Math.min(best.get(id) ?? Infinity, distance));
  }
  const ordered = [...best].sort((a, b) => a[1] - b[1]);
  if (!ordered.length) return { status: "none" };
  if (ordered.length > 1 && ordered[1][1] - ordered[0][1] <= 2) return { status: "ambiguous" };
  return { status: "found", id: ordered[0][0] };
}

/** Decide which action owns a map click when pairing, comparing, and pinning coexist. */
export function modernMapClickAction(input: {
  comparisonMode: boolean;
  showOverlay: boolean;
  allowMapPick: boolean;
  placingSuggestion: boolean;
  markerHit: boolean;
}): "point" | "suggestion" | "none" {
  if (input.comparisonMode && input.allowMapPick) return "point";
  if (input.showOverlay && input.placingSuggestion) return "suggestion";
  if (input.showOverlay || input.comparisonMode || !input.allowMapPick || input.markerHit)
    return "none";
  return "point";
}

/** Change the displayed fit without recreating the map or moving its camera. */
export function syncHistoricOverlayCoordinates(
  map: maplibregl.Map | null | undefined,
  coordinates: HistoricOverlayCorners
): void {
  if (!map?.style) return;
  const source = map.getSource(overlaySourceId) as maplibregl.CanvasSource | undefined;
  source?.setCoordinates(coordinates);
}

interface ComparisonDragOptions {
  map: maplibregl.Map;
  getSide: () => "historic" | "modern";
  isEnabled: () => boolean;
  getTransform: () => AffineTransform | undefined;
  getPoints: () => GroundControlPoint[];
  getVectors: () => ResidualVector[];
  getSelectedId: () => string | undefined;
  onSelect?: (id: string) => void;
  onDrop: (
    id: string,
    side: "historic" | "modern",
    location: MapCoordinate,
    transformAtStart: AffineTransform | undefined
  ) => void;
}

interface ComparisonDragState {
  pointerId: number;
  pointerType: string;
  id: string;
  side: "historic" | "modern";
  preferenceAtStart: "historic" | "modern";
  startX: number;
  startY: number;
  moved: boolean;
  panWasEnabled: boolean;
  transformAtStart?: AffineTransform;
}

/** Preview a dragged endpoint locally; commit only once on a valid pointer release. */
export function installComparisonDrag(options: ComparisonDragOptions): {
  cancel: () => void;
  dispose: () => void;
} {
  const { map } = options;
  const canvas = map.getCanvas();
  const container = map.getCanvasContainer();
  let drag: ComparisonDragState | undefined;

  function pixelAt(event: PointerEvent): [number, number] {
    const bounds = canvas.getBoundingClientRect();
    return [event.clientX - bounds.left, event.clientY - bounds.top];
  }

  function locationAt(event: PointerEvent): MapCoordinate {
    const location = map.unproject(pixelAt(event)).wrap();
    return { longitude: location.lng, latitude: location.lat, crs: "EPSG:4326" };
  }

  function resetPreview() {
    updateControlPointSource(map, options.getPoints(), options.getSelectedId());
    updateComparisonSource(map, options.getVectors(), options.getSelectedId());
  }

  function finish(event?: PointerEvent) {
    if (!drag || (event && drag.pointerId !== event.pointerId)) return;
    const completed = drag;
    drag = undefined;
    if (canvas.hasPointerCapture(completed.pointerId)) {
      canvas.releasePointerCapture(completed.pointerId);
    }
    if (completed.panWasEnabled) map.dragPan.enable();
    canvas.style.cursor = "";
    // Always restore real points first, including when the parent rejects a drop.
    resetPreview();
    if (
      event &&
      completed.moved &&
      options.isEnabled() &&
      options.getSide() === completed.preferenceAtStart
    ) {
      options.onDrop(completed.id, completed.side, locationAt(event), completed.transformAtStart);
    } else if (event && !completed.moved && options.isEnabled()) {
      options.onSelect?.(completed.id);
    }
  }

  function onPointerDown(event: PointerEvent) {
    if (
      drag ||
      !options.isEnabled() ||
      !event.isPrimary ||
      event.button !== 0 ||
      !options.getTransform()
    ) {
      return;
    }
    const preferenceAtStart = options.getSide();
    const pixel = pixelAt(event);
    const hitTolerance = 4;
    const hitBounds: [[number, number], [number, number]] = [
      [pixel[0] - hitTolerance, pixel[1] - hitTolerance],
      [pixel[0] + hitTolerance, pixel[1] + hitTolerance]
    ];
    const vectors = options.getVectors();
    const selectedId = options.getSelectedId();
    const candidates: { id: string; side: "historic" | "modern"; distance: number }[] = [];
    for (const side of ["historic", "modern"] as const) {
      const layer = side === "historic" ? comparisonPredictedLayerId : sourceId;
      if (!map.getLayer(layer)) continue;
      for (const feature of map.queryRenderedFeatures(hitBounds, { layers: [layer] })) {
        const id = feature.properties?.id;
        if (typeof id !== "string") continue;
        const vector = vectors.find((item) => item.id === id);
        if (!vector) continue;
        const position = map.project(side === "historic" ? vector.predicted : vector.observed);
        const distanceFromCenter = Math.hypot(pixel[0] - position.x, pixel[1] - position.y);
        // A historic symbol is a ring, while a modern symbol is a filled disk.
        // Score the distance to the visible part so either can be grabbed
        // without first selecting a drag mode, even when their circles overlap.
        const radius =
          side === "historic" ? (id === selectedId ? 17 : 12) : id === selectedId ? 10 : 8;
        const strokeWidth = id === selectedId ? 4 : 2;
        const distance =
          side === "historic"
            ? Math.max(0, Math.abs(distanceFromCenter - radius) - strokeWidth / 2)
            : Math.max(0, distanceFromCenter - radius - strokeWidth);
        if (distance > hitTolerance) continue;
        candidates.push({ id, side, distance });
      }
    }
    if (candidates.length === 0) return;
    const selectedCandidates = candidates.filter((candidate) => candidate.id === selectedId);
    const available = selectedCandidates.length > 0 ? selectedCandidates : candidates;
    available.sort((a, b) =>
      Math.abs(a.distance - b.distance) > 0.01
        ? a.distance - b.distance
        : Number(b.side === preferenceAtStart) - Number(a.side === preferenceAtStart)
    );
    const { id, side } = available[0];
    const transform = options.getTransform();
    const transformAtStart = transform
      ? { parameters: [...transform.parameters] as AffineTransform["parameters"] }
      : undefined;
    const panWasEnabled = map.dragPan.isEnabled();
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    drag = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      id,
      side,
      preferenceAtStart,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      panWasEnabled,
      transformAtStart
    };
    if (side === "modern") {
      updateControlPointSource(map, options.getPoints(), options.getSelectedId(), id);
    } else {
      updateComparisonSource(map, options.getVectors(), options.getSelectedId(), id);
    }
    event.preventDefault();
    // Stop a prior row-selection ease so the view stays fixed while dragging.
    map.stop();
    if (panWasEnabled) map.dragPan.disable();
    canvas.style.cursor = "grabbing";
  }

  function onPointerMove(event: PointerEvent) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!options.isEnabled() || options.getSide() !== drag.preferenceAtStart) {
      finish();
      return;
    }
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) {
      return;
    }
    drag.moved = true;
    const location = locationAt(event);
    const previewPosition: [number, number] = [location.longitude, location.latitude];
    const previewVectors = options
      .getVectors()
      .map((vector) =>
        vector.id !== drag?.id
          ? vector
          : drag.side === "historic"
            ? { ...vector, predicted: previewPosition }
            : { ...vector, observed: previewPosition }
      );
    updateComparisonSource(
      map,
      previewVectors,
      options.getSelectedId(),
      drag.side === "historic" ? drag.id : undefined
    );
    if (drag.side === "modern") {
      const previewPoints = options
        .getPoints()
        .map((point) => (point.id === drag?.id ? { ...point, modernLocation: location } : point));
      updateControlPointSource(map, previewPoints, options.getSelectedId(), drag.id);
    }
    event.preventDefault();
  }

  function onPointerUp(event: PointerEvent) {
    finish(event);
  }

  function onPointerCancel(event: PointerEvent) {
    if (drag?.pointerId === event.pointerId) finish();
  }

  function onEscape(event: KeyboardEvent) {
    if (drag && event.key === "Escape") {
      event.preventDefault();
      finish();
    }
  }

  // MapLibre also listens to legacy touch events. Keep them from starting a
  // separate pan or pinch while a captured touch pointer is moving a point.
  function suppressTouch(event: TouchEvent) {
    if (drag?.pointerType !== "touch") return;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("lostpointercapture", onPointerCancel);
  window.addEventListener("keydown", onEscape);
  container.addEventListener("touchstart", suppressTouch, { capture: true, passive: false });
  container.addEventListener("touchmove", suppressTouch, { capture: true, passive: false });
  container.addEventListener("touchend", suppressTouch, { capture: true, passive: false });
  container.addEventListener("touchcancel", suppressTouch, { capture: true, passive: false });

  return {
    cancel: () => finish(),
    dispose: () => {
      finish();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("lostpointercapture", onPointerCancel);
      window.removeEventListener("keydown", onEscape);
      container.removeEventListener("touchstart", suppressTouch, true);
      container.removeEventListener("touchmove", suppressTouch, true);
      container.removeEventListener("touchend", suppressTouch, true);
      container.removeEventListener("touchcancel", suppressTouch, true);
    }
  };
}

function updateControlPointSource(
  map: maplibregl.Map | null | undefined,
  points: GroundControlPoint[],
  selectedId?: string,
  movingPointId?: string
) {
  if (!map?.style) {
    return;
  }
  const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
  source?.setData(controlPointGeoJson(points, selectedId, movingPointId));
}

function updateComparisonSource(
  map: maplibregl.Map | null | undefined,
  vectors: ResidualVector[],
  selectedId?: string,
  movingHistoricId?: string
) {
  if (!map?.style) return;
  const source = map.getSource(comparisonSourceId) as maplibregl.GeoJSONSource | undefined;
  source?.setData(comparisonGeoJson(vectors, selectedId, movingHistoricId));
}

function updateOverlay(
  map: maplibregl.Map | null | undefined,
  showOverlay: boolean,
  overlayOpacity: number
) {
  if (!map?.style || !map.getLayer(overlayLayerId)) {
    return;
  }
  map.setLayoutProperty(overlayLayerId, "visibility", showOverlay ? "visible" : "none");
  map.setPaintProperty(overlayLayerId, "raster-opacity", overlayOpacity);
}

function addHistoricOverlay(
  map: maplibregl.Map,
  historicImageUrl: string,
  historicDisplayHeight: number | undefined,
  historicWarp: PiecewiseWarp | undefined,
  getOverlayCorners: () => HistoricOverlayCorners,
  currentStyle: () => HistoricOverlayStyle,
  currentPaint: () => { visible: boolean; opacity: number },
  onRestyleReady: (restyle: (style: HistoricOverlayStyle) => void) => void,
  onStyleError: (message: string | undefined) => void,
  onReady: (reducedResolution: boolean) => void,
  onError: () => void
): () => void {
  const image = new Image();
  image.decoding = "async";
  image.onload = () => {
    if (map.getSource(overlaySourceId)) {
      return;
    }
    const canvas = document.createElement("canvas");
    if (!image.naturalWidth || !image.naturalHeight) {
      onError();
      return;
    }
    const gl = map.getCanvas().getContext("webgl2") ?? map.getCanvas().getContext("webgl");
    const maxTextureSize = gl ? (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) : 4096;
    if (!Number.isFinite(maxTextureSize) || maxTextureSize < 1) {
      onError();
      return;
    }
    const sourceHeight = historicDisplayHeight ?? image.naturalHeight;
    if (sourceHeight < 1 || sourceHeight > image.naturalHeight) {
      onError();
      return;
    }
    const scale = Math.min(1, maxTextureSize / Math.max(image.naturalWidth, sourceHeight));
    const sourceCanvas = historicWarp ? document.createElement("canvas") : canvas;
    sourceCanvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
    sourceCanvas.height = Math.max(1, Math.floor(sourceHeight * scale));
    let warpLayout: ReturnType<typeof warpOverlayLayout> | undefined;
    try {
      if (historicWarp) {
        warpLayout = warpOverlayLayout(
          historicWarp,
          Math.min(maxTextureSize, Math.max(sourceCanvas.width, sourceCanvas.height))
        );
        canvas.width = warpLayout.width;
        canvas.height = warpLayout.height;
      }
    } catch {
      onError();
      return;
    }
    const context = canvas.getContext("2d");
    const sourceContext = sourceCanvas.getContext("2d");
    if (!context || !sourceContext) {
      onError();
      return;
    }
    try {
      const attachOverlay = () => {
        const paint = currentPaint();
        map.addSource(overlaySourceId, {
          type: "canvas",
          canvas,
          coordinates: getOverlayCorners(),
          animate: false
        });
        map.addLayer(
          {
            id: overlayLayerId,
            type: "raster",
            source: overlaySourceId,
            layout: { visibility: paint.visible ? "visible" : "none" },
            paint: { "raster-opacity": paint.opacity }
          },
          comparisonLineLayerId
        );
      };
      const drawStyle = (style: HistoricOverlayStyle) => {
        try {
          sourceContext.clearRect(0, 0, sourceCanvas.width, sourceCanvas.height);
          sourceContext.drawImage(
            image,
            0,
            0,
            image.naturalWidth,
            sourceHeight,
            0,
            0,
            sourceCanvas.width,
            sourceCanvas.height
          );
          if (style === "ink") {
            const imageData = sourceContext.getImageData(
              0,
              0,
              sourceCanvas.width,
              sourceCanvas.height
            );
            fadeLightBackground(imageData.data);
            sourceContext.putImageData(imageData, 0, 0);
          }
          if (historicWarp && warpLayout) {
            context.clearRect(0, 0, canvas.width, canvas.height);
            drawWarpOverlay(
              context,
              sourceCanvas,
              sourceCanvas.width,
              sourceCanvas.height,
              sourceHeight,
              historicWarp,
              warpLayout
            );
          }
          onStyleError(undefined);
        } catch {
          // Cross-origin security can block pixel reads and WebGL uploads.
          onStyleError(
            "The light-background view could not be created. Try Original scan or use a local or same-origin review copy; a cross-origin image may also prevent the original overlay from rendering."
          );
          if (historicWarp) {
            onError();
            return false;
          }
        }

        const source = map.getSource(overlaySourceId) as maplibregl.CanvasSource | undefined;
        if (source) {
          try {
            // A new source will upload the current canvas even if its previous
            // tile was off screen. Keep the map and camera unchanged.
            map.removeLayer(overlayLayerId);
            map.removeSource(overlaySourceId);
            attachOverlay();
          } catch {
            onError();
            return false;
          }
        }
        return true;
      };
      if (!drawStyle(currentStyle())) return;
      attachOverlay();
      onRestyleReady(drawStyle);
      onReady(scale < 1);
    } catch {
      onError();
    }
  };
  image.onerror = onError;
  image.src = historicImageUrl;
  return () => {
    image.onload = null;
    image.onerror = null;
  };
}

/** Project each reciprocal suggestion connection once; the transform is provisional. */
export function projectHistoricPixel(
  pixel: { x: number; y: number },
  transform?: AffineTransform,
  warp?: PiecewiseWarp
) {
  return warp
    ? applyPiecewiseWarp(warp, pixel)
    : transform
      ? applyAffineTransform(transform, pixel)
      : undefined;
}

export function suggestionLinkGeoJson(
  pins: SuggestionPin[],
  transform: AffineTransform | undefined,
  warp?: PiecewiseWarp
) {
  const features: Array<{
    type: "Feature";
    properties: Record<string, never>;
    geometry: { type: "LineString"; coordinates: [[number, number], [number, number]] };
  }> = [];
  if (!transform && !warp) return { type: "FeatureCollection" as const, features };
  const indexes = new Map(pins.map((pin, index) => [pin.id, index]));
  for (let index = 0; index < pins.length; index += 1) {
    const pin = pins[index];
    for (const linkedId of pin.linkedPinIds ?? []) {
      const otherIndex = indexes.get(linkedId);
      if (otherIndex === undefined || otherIndex <= index) continue;
      const other = pins[otherIndex];
      if (!other.linkedPinIds?.includes(pin.id)) continue;
      const firstProjected = projectHistoricPixel(pin.historicPixel, transform, warp);
      const secondProjected = projectHistoricPixel(other.historicPixel, transform, warp);
      if (!firstProjected || !secondProjected) continue;
      const first = fromWebMercator(firstProjected);
      const second = fromWebMercator(secondProjected);
      if (
        !Number.isFinite(first.longitude) ||
        !Number.isFinite(first.latitude) ||
        !Number.isFinite(second.longitude) ||
        !Number.isFinite(second.latitude) ||
        Math.abs(first.longitude) > 180 ||
        Math.abs(second.longitude) > 180 ||
        Math.abs(first.latitude) > 85.0511287798 ||
        Math.abs(second.latitude) > 85.0511287798 ||
        Math.abs(first.longitude - second.longitude) > 180
      )
        continue;
      features.push({
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [
            [first.longitude, first.latitude],
            [second.longitude, second.latitude]
          ]
        }
      });
    }
  }
  return { type: "FeatureCollection" as const, features };
}

export function controlPointGeoJson(
  points: GroundControlPoint[],
  selectedId?: string,
  movingPointId?: string
) {
  const numbers = controlPointNumbers(points);
  return {
    type: "FeatureCollection" as const,
    features: points
      .filter((point) => point.enabled || point.id === movingPointId)
      .map((point) => ({
        type: "Feature" as const,
        properties: {
          id: point.id,
          label: point.label,
          role: point.role,
          number: numbers.get(point.id),
          selected: point.id === selectedId || point.id === movingPointId,
          moving: point.id === movingPointId,
          enabled: point.enabled
        },
        geometry: {
          type: "Point" as const,
          coordinates: [point.modernLocation.longitude, point.modernLocation.latitude] as [
            number,
            number
          ]
        }
      }))
  };
}

// Each digit is a compact 3 x 5 bitmap. Rendering these as local generated
// images avoids making map-label rendering depend on a remote glyph server.
const digits: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"]
};

function pointNumberImage(value: string) {
  const size = 24;
  const data = new Uint8Array(size * size * 4);
  const scale = value.length <= 2 ? 2 : 1;
  const width = (value.length * 4 - 1) * scale;
  const left = Math.floor((size - width) / 2);
  const top = Math.floor((size - 5 * scale) / 2);
  for (const [index, digit] of [...value].entries()) {
    for (let y = 0; y < 5; y += 1) {
      for (let x = 0; x < 3; x += 1) {
        if (digits[digit]?.[y]?.[x] !== "1") continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = left + (index * 4 + x) * scale + sx;
            const py = top + y * scale + sy;
            if (px < 0 || px >= size || py < 0 || py >= size) continue;
            const offset = (py * size + px) * 4;
            data[offset] = 255;
            data[offset + 1] = 255;
            data[offset + 2] = 255;
            data[offset + 3] = 255;
          }
        }
      }
    }
  }
  return { width: size, height: size, data };
}
