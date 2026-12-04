import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./editorApi";
import { ClassBars } from "./DatasetViews";
import type { ColumnRole, DatasetAnalysis, DatasetVersion, ParseOptions, Session } from "./editorTypes";

const ENCODINGS = ["utf-8", "utf-8-sig", "utf-16", "latin-1", "cp1252"];
const DELIMITERS: [string, string][] = [
  [",", "Comma"],
  [";", "Semicolon"],
  ["\t", "Tab"],
  ["|", "Pipe"],
];
const ROLE_LABELS: Record<ColumnRole, string> = { label: "Label", feature: "Numeric feature", categorical: "Categorical feature", text: "Text", ignore: "Ignore" };

/** Mirrors the server-side role checks so problems show before the import is attempted. */
export function roleProblems(columns: { name: string; type: string; role?: ColumnRole }[]): string[] {
  const problems: string[] = [];
  const labels = columns.filter((column) => column.role === "label");
  const texts = columns.filter((column) => column.role === "text");
  const features = columns.filter((column) => column.role === "feature" || column.role === "categorical");
  if (labels.length > 1) problems.push("Only one column can be the label.");
  if (texts.length > 1) problems.push("Only one column can be the text.");
  if (texts.length && features.length) problems.push("A dataset is either text (one text column) or tabular (features), not both.");
  for (const column of columns) if (column.role === "feature" && column.type === "string") problems.push(`“${column.name}” contains text; mark it as text or ignore it.`);
  if (!labels.length) problems.push("No label column selected: the dataset will be imported as unlabelled.");
  return problems;
}

type Props = {
  projectId: string;
  file: File;
  session: Session;
  close: () => void;
  imported: (version: DatasetVersion) => void;
};

export function DatasetImport({ projectId, file, session, close, imported }: Props) {
  const [name, setName] = useState(file.name.replace(/\.(csv|tsv|txt)$/i, ""));
  const [parse, setParse] = useState<ParseOptions | null>(null);
  const [analysis, setAnalysis] = useState<DatasetAnalysis | null>(null);
  const [roles, setRoles] = useState<Record<string, ColumnRole>>({});
  const [missing, setMissing] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const csrf: Record<string, string> = session.csrf_token ? { "X-CSRF-Token": session.csrf_token } : {};

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  // Analyse on open (auto-detect) and again whenever the user changes a parsing option.
  useEffect(() => {
    const current = ++request.current;
    const form = new FormData();
    form.set("file", file);
    if (parse) form.set("parse", JSON.stringify(parse));
    setError(null);
    void api<DatasetAnalysis>(`/api/v1/projects/${projectId}/datasets/analyze`, { method: "POST", headers: csrf, body: form })
      .then((result) => {
        if (current !== request.current) return;
        setAnalysis(result);
        setRoles(Object.fromEntries(result.columns.map((column) => [column.name, column.role ?? "ignore"])));
        if (!parse) {
          setParse(result.parse);
          setMissing(result.parse.missing_values.filter(Boolean).join(", "));
        }
      })
      .catch((reason) => {
        if (current === request.current) {
          setAnalysis(null);
          setError(reason instanceof Error ? reason.message : "Could not read the file.");
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, parse, projectId]);

  const columns = useMemo(() => (analysis?.columns ?? []).map((column) => ({ ...column, role: roles[column.name] })), [analysis, roles]);
  const problems = roleProblems(columns);
  const blocking = problems.filter((problem) => !problem.startsWith("No label"));
  const labelName = columns.find((column) => column.role === "label")?.name;

  function option<K extends keyof ParseOptions>(key: K, next: ParseOptions[K]) {
    if (parse) setParse({ ...parse, [key]: next });
  }

  async function submit() {
    if (!parse || !analysis) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set("name", name.trim() || file.name);
    form.set("file", file);
    form.set("parse", JSON.stringify(parse));
    form.set("column_roles", JSON.stringify(roles));
    try {
      imported(await api<DatasetVersion>(`/api/v1/projects/${projectId}/datasets`, { method: "POST", headers: csrf, body: form }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Import failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <header className="modal__header">
          <div>
            <p className="eyebrow">Import dataset</p>
            <h2 id="import-title">{file.name}</h2>
          </div>
          <button className="panel-close" aria-label="Cancel import" onClick={close}>
            ×
          </button>
        </header>
        <div className="modal__body">
          <label className="import-name">
            Dataset name
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          {parse && (
            <fieldset className="import-parse">
              <legend>File format</legend>
              <label>
                Encoding
                <select value={parse.encoding} onChange={(event) => option("encoding", event.target.value)}>
                  {ENCODINGS.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
              <label>
                Delimiter
                <select value={parse.delimiter} onChange={(event) => option("delimiter", event.target.value)}>
                  {DELIMITERS.map(([value, label]) => (
                    <option key={label} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Decimal
                <select value={parse.decimal} onChange={(event) => option("decimal", event.target.value)}>
                  <option value=".">Point (1.5)</option>
                  <option value=",">Comma (1,5)</option>
                </select>
              </label>
              <label>
                Missing values
                <input
                  value={missing}
                  placeholder="comma-separated, e.g. NA, ?"
                  onChange={(event) => setMissing(event.target.value)}
                  onBlur={() => option("missing_values", ["", ...missing.split(",").map((item) => item.trim()).filter(Boolean)])}
                />
              </label>
              <label className="checkbox-label">
                <input type="checkbox" checked={parse.has_header} onChange={(event) => option("has_header", event.target.checked)} />
                First row is a header
              </label>
            </fieldset>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {analysis && (
            <>
              <p className="muted">
                {analysis.row_count.toLocaleString()} rows · {analysis.columns.length} columns · suggested roles can be changed below
              </p>
              <div className="table-scroll">
                <table className="import-table">
                  <thead>
                    <tr>
                      <th>Column</th>
                      <th>Type</th>
                      <th>Missing</th>
                      <th>Distinct</th>
                      <th>Examples</th>
                      <th>Role</th>
                    </tr>
                  </thead>
                  <tbody>
                    {columns.map((column) => (
                      <tr key={column.name}>
                        <td>
                          <strong>{column.name}</strong>
                        </td>
                        <td>{column.type}</td>
                        <td>{column.missing ?? 0}</td>
                        <td>{column.distinct}</td>
                        <td className="import-table__examples">{column.examples?.join(" · ")}</td>
                        <td>
                          <select aria-label={`Role of ${column.name}`} value={column.role} onChange={(event) => setRoles({ ...roles, [column.name]: event.target.value as ColumnRole })}>
                            {(Object.keys(ROLE_LABELS) as ColumnRole[]).map((role) => (
                              <option key={role} value={role} disabled={role === "feature" && column.type === "string"}>
                                {ROLE_LABELS[role]}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {labelName && labelName === analysis.label_column && Object.keys(analysis.class_distribution).length > 0 && (
                <>
                  <p className="eyebrow">Classes in “{labelName}”</p>
                  <ClassBars counts={analysis.class_distribution} />
                </>
              )}
              {problems.map((problem) => (
                <p key={problem} className={problem.startsWith("No label") ? "muted" : "form-error"} role={problem.startsWith("No label") ? undefined : "alert"}>
                  {problem}
                </p>
              ))}
              <p className="eyebrow">Preview</p>
              <div className="table-scroll">
                <table className="import-table">
                  <thead>
                    <tr>
                      {analysis.columns.map((column) => (
                        <th key={column.name}>{column.name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.preview.map((row, index) => (
                      <tr key={index}>
                        {analysis.columns.map((column) => (
                          <td key={column.name} className="import-table__examples">
                            {row[column.name]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {!analysis && !error && <p className="muted">Reading file…</p>}
        </div>
        <footer className="modal__footer">
          <button onClick={close}>Cancel</button>
          <button className="add-node-button" disabled={!analysis || busy || blocking.length > 0 || !name.trim()} onClick={() => void submit()}>
            {busy ? "Importing…" : "Import dataset"}
          </button>
        </footer>
      </section>
    </div>
  );
}
