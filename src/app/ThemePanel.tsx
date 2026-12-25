import { useState, useEffect, useRef } from "react";
import { api } from "../api";
import { layout } from "../../sdk/office";
import art from "../headquarters.png";
async function store(key: string, write?: Blob | null) {
  const db = await new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open("office-art", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("plates");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  try {
    return await new Promise<Blob | undefined>((ok, no) => {
      const t = db.transaction(
        "plates",
        write === undefined ? "readonly" : "readwrite",
      );
      const s = t.objectStore("plates");
      const r =
        write === undefined
          ? s.get(key)
          : write
            ? s.put(write, key)
            : s.delete(key);
      t.oncomplete = () => ok(write === undefined ? r.result : undefined);
      t.onabort = () => no(t.error);
    });
  } finally {
    db.close();
  }
}
async function draw(file: Blob, c: HTMLCanvasElement) {
  if (file.size > 12 * 1024 * 1024 || file.type !== "image/png") throw Error();
  const h = new DataView(await file.slice(0, 24).arrayBuffer());
  if (
    h.getUint32(0) !== 0x89504e47 ||
    h.getUint32(16) !== layout.width ||
    h.getUint32(20) !== layout.height
  )
    throw Error();
  const b = await createImageBitmap(file);
  try {
    if (b.width !== layout.width || b.height !== layout.height) throw Error();
    c.getContext("2d")!.drawImage(b, 0, 0);
  } finally {
    b.close();
  }
}
function Plate({ file }: { file?: Blob }) {
  const c = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (file && c.current) void draw(file, c.current).catch(() => {});
  }, [file]);
  return file ? (
    <canvas
      key={file.size}
      ref={c}
      width={layout.width}
      height={layout.height}
    />
  ) : null;
}
export function ThemedArt({
  office,
  revision,
  onCustom,
}: {
  office: string;
  revision: number;
  onCustom: (custom: boolean) => void;
}) {
  const [file, set] = useState<Blob>();
  useEffect(() => {
    let valid = true;
    store(office)
      .then((f) => {
        if (valid) { set(f); onCustom(!!f); }
      })
      .catch(() => {});
    return () => {
      valid = false;
    };
  }, [office, revision, onCustom]);
  return <Plate file={file} />;
}
export function ThemePanel({
  office,
  saved,
}: {
  office: string;
  saved: () => void;
}) {
  const [ready, enable] = useState(false);
  useEffect(() => {
    api("/api/artwork")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => enable(!!d?.ready))
      .catch(() => {});
  }, []);
  const [file, set] = useState<Blob>(),
    [err, warn] = useState(""),
    [busy, lock] = useState(false);
  async function apply(f: Blob | null) {
    lock(true);
    try {
      await store(office, f);
      saved();
    } catch {
      warn("Could not save artwork in this browser.");
    } finally {
      lock(false);
    }
  }
  return (
    <>
      <p>
        Change the scenery for this office in this browser. People, room actions
        and permissions stay the same.
      </p>
      {ready && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const f = new FormData(e.currentTarget);
            lock(true);
            warn("");
            set(undefined);
            try {
              const result = await api("/api/artwork", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  room: Number(f.get("room")),
                  description: f.get("description"),
                }),
              });
              if (!result.ok) throw Error();
              const png = await result.blob();
              const canvas = document.createElement("canvas");
              canvas.width = layout.width;
              canvas.height = layout.height;
              await draw(png, canvas);
              set(png);
            } catch {
              warn("Preview unavailable. Your existing artwork is unchanged.");
            } finally {
              lock(false);
            }
          }}
        >
          <h3>Theme Maker · Pro</h3>
          <label>
            Redesign
            <select name="room">
              <option value="-1">Entire office</option>
              {layout.rooms.map((r, i) => (
                <option key={r.name} value={i}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Describe the space
            <textarea
              name="description"
              placeholder="A quiet cedar library overlooking Kyoto…"
              minLength={4}
              maxLength={500}
              required
            />
          </label>
          <small>
            One request sends your description and the original blank template
            to the configured image provider. Provider charges may apply.
          </small>
          <button disabled={busy}>
            {busy ? "Preparing preview…" : "Generate preview"}
          </button>
        </form>
      )}
      <a className="btn" href={art} download="headquarters-template.png">
        Download blank template
      </a>
      <label>
        Preview a 1536 × 1024 PNG
        <input
          type="file"
          accept="image/png"
          disabled={busy}
          onChange={async (e) => {
            set(undefined);
            warn("");
            const f = e.target.files?.[0];
            if (!f) return;
            lock(true);
            try {
              const c = document.createElement("canvas");
              c.width = layout.width;
              c.height = layout.height;
              await draw(f, c);
              set(f);
            } catch {
              warn("Use a 1536 × 1024 PNG up to 12 MB.");
            } finally {
              lock(false);
            }
          }}
        />
      </label>
      {err && <p role="alert">{err}</p>}
      {file && (
        <>
          <Plate file={file} />
          <button
            className="primary"
            disabled={busy}
            onClick={() => apply(file)}
          >
            Apply artwork
          </button>
        </>
      )}
      <button disabled={busy} onClick={() => apply(null)}>
        Restore original artwork
      </button>
    </>
  );
}
