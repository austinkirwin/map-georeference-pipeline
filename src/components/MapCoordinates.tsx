import { useId, useState, type FormEvent } from "react";
import type { AffineTransform } from "../lib/georeference";
import { historicOverlayCorners } from "../lib/historicOverlay";
import { mapCoordinateLookup } from "../lib/mapCoordinateLookup";

interface MapCoordinatesProps {
  transform?: AffineTransform;
  width: number;
  height: number;
}

/** Display the current draft's complete image footprint and coordinate lookup. */
export function MapCoordinates({ transform, width, height }: MapCoordinatesProps) {
  const latitudeId = useId();
  const longitudeId = useId();
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const corners = historicOverlayCorners(transform, width, height);
  const result = submitted
    ? mapCoordinateLookup(latitude, longitude, transform, width, height)
    : null;
  const cornerNames = ["Top left", "Top right", "Bottom right", "Bottom left"];

  function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
  }

  return (
    <section className="panel" aria-label="Provisional map coordinates">
      <p className="eyebrow">Map coordinates</p>
      <h2>Provisional image footprint</h2>
      <p className="panel-note">
        Corners are latitude and longitude (WGS84) estimated from the current fit. They bound the
        entire scanned sheet, including margins and legend, not just the mapped area.
      </p>
      {corners ? (
        <ul className="evidence-list">
          {corners.map(([lon, lat], index) => (
            <li key={cornerNames[index]}>
              <strong>{cornerNames[index]}</strong>: {lat.toFixed(6)}, {lon.toFixed(6)} (lat, lon)
            </li>
          ))}
        </ul>
      ) : (
        <p className="panel-note">Add at least three usable fit points to estimate coordinates.</p>
      )}
      <form onSubmit={lookup}>
        <p className="panel-note">Locate a known modern coordinate on the historic image:</p>
        <label className="field-label" htmlFor={latitudeId}>
          Latitude
        </label>
        <input
          id={latitudeId}
          type="text"
          inputMode="decimal"
          value={latitude}
          onChange={(event) => {
            setLatitude(event.target.value);
            setSubmitted(false);
          }}
          disabled={!corners}
        />
        <label className="field-label" htmlFor={longitudeId}>
          Longitude
        </label>
        <input
          id={longitudeId}
          type="text"
          inputMode="decimal"
          value={longitude}
          onChange={(event) => {
            setLongitude(event.target.value);
            setSubmitted(false);
          }}
          disabled={!corners}
        />
        <button className="text-button" type="submit" disabled={!corners}>
          Find image pixel
        </button>
      </form>
      {result ? (
        <p className="panel-note" role="status">
          {result.ok
            ? `Estimated image position: x ${result.pixel.x.toFixed(1)}, y ${result.pixel.y.toFixed(1)} pixels from the top left.`
            : result.reason === "outside-image"
              ? "This coordinate is outside the estimated image footprint."
              : result.reason === "invalid-location"
                ? "Enter valid decimal latitude and longitude within the supported map range."
                : "The current fit cannot locate this coordinate."}
        </p>
      ) : null}
      <p className="panel-note">
        A location on the image may fall in a margin or legend. Fit errors and source uncertainty
        remain; the lookup does not identify a zoning district or ordinance. Address research also
        requires a verified location, historical jurisdiction, adopted map and controlling
        ordinance.
      </p>
    </section>
  );
}
