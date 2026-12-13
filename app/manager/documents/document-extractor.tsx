"use client";

import { useRef, useState } from "react";
import { Alert, Button, Card, Label, Textarea } from "@/components/ui/primitives";

const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

interface ExtractionFields {
  customerName: string | null;
  serviceType: string | null;
  serviceDetails: string | null;
  amountMyr: number | null;
  documentDate: string | null;
  confidence: "low" | "medium" | "high";
  uncertainty: string;
}

interface ExtractionResponse {
  mode: "ai" | "system_fallback" | "error";
  source?: string;
  note?: string;
  fields?: ExtractionFields | null;
  error?: { message?: string };
}

const TEXT_FIELDS = [
  ["customerName", "Customer name"],
  ["serviceType", "Service type"],
  ["serviceDetails", "Service details"],
  ["amountMyr", "Amount (RM)"],
  ["documentDate", "Date"],
] as const;

type EditableField = (typeof TEXT_FIELDS)[number][0];
type EditableFields = Record<EditableField, string>;

function editable(fields: ExtractionFields): EditableFields {
  return {
    customerName: fields.customerName ?? "",
    serviceType: fields.serviceType ?? "",
    serviceDetails: fields.serviceDetails ?? "",
    amountMyr: fields.amountMyr === null ? "" : String(fields.amountMyr),
    documentDate: fields.documentDate ?? "",
  };
}

export function DocumentExtractor({ aiConfigured }: { aiConfigured: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ExtractionResponse | null>(null);
  const [fields, setFields] = useState<EditableFields | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function extract() {
    if (!file || loading) return;
    if (file.size > MAX_DOCUMENT_BYTES) {
      setError("This file is larger than 4 MB. Choose a smaller PDF or a photo of the page.");
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    setFields(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/ai/extract-document", {
        method: "POST",
        body: form,
      });
      const body = (await response.json()) as ExtractionResponse;
      if (!response.ok || body.mode === "error") {
        setError(body.error?.message ?? "Document extraction failed.");
        return;
      }
      setResult(body);
      if (body.fields) setFields(editable(body.fields));
    } catch {
      setError("The extraction request failed. No fields were saved.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <h2 className="text-base font-semibold text-slate-900">Document</h2>
        <p className="mt-1 text-sm text-slate-600">
          A PDF or a photo (JPEG, PNG or WebP), up to 4 MB. Use test documents only, not real
          customer files.{" "}
          <a
            href="/samples/sample-service-invoice.pdf"
            download
            className="font-medium text-blue-700 underline underline-offset-2"
          >
            Download a sample invoice (PDF)
          </a>
        </p>
        <div className="mt-4">
          <Label htmlFor="document-file">Document</Label>
          <input
            ref={inputRef}
            id="document-file"
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setResult(null);
              setFields(null);
              setError(null);
            }}
            className="block min-h-11 w-full text-sm text-slate-700 file:mr-3 file:min-h-11 file:rounded-md file:border-0 file:bg-blue-50 file:px-3 file:text-sm file:font-medium file:text-blue-800"
          />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button type="button" onClick={() => void extract()} disabled={!file || loading}>
            {loading ? "Reading…" : "Extract for review"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={loading || (!file && !result)}
            onClick={() => {
              setFile(null);
              setResult(null);
              setFields(null);
              setError(null);
              if (inputRef.current) inputRef.current.value = "";
            }}
          >
            Clear
          </Button>
        </div>
        <div className="mt-4">
          {aiConfigured ? (
            <Alert tone="info">
              Bedrock is configured. Each result says whether AI read it. Nothing is applied to an
              order automatically.
            </Alert>
          ) : (
            <Alert tone="warning">
              <strong>System fallback.</strong> No AI model is configured here, so the file is only
              checked; no fields are read.
            </Alert>
          )}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Preview only: nothing is written to the database, no order changes and no customer is
          contacted. The file goes only to Amazon Bedrock, and only when AI is configured.
        </p>
      </Card>

      <Card>
        <h2 className="text-base font-semibold text-slate-900">Extracted fields</h2>
        <p className="mt-1 text-sm text-slate-600">
          Check and edit the fields here. They are not saved and do not change any record.
        </p>
        {error ? (
          <div className="mt-4">
            <Alert tone="error">{error}</Alert>
          </div>
        ) : null}
        {!result && !error ? (
          <p className="mt-4 text-sm text-slate-500">
            Choose a document and press “Extract for review”.
          </p>
        ) : null}
        {result ? (
          <div className="mt-4 space-y-4">
            <Alert tone={result.mode === "ai" ? "success" : "warning"}>
              <strong>
                {result.mode === "ai" ? "AI extraction" : "System check only (AI unavailable)"}
              </strong>
              {result.mode === "ai" && result.source ? ` · ${result.source}` : ""}
              {result.note ? <span className="mt-1 block">{result.note}</span> : null}
            </Alert>
            {result.fields && fields ? (
              <>
                {TEXT_FIELDS.map(([key, label]) => (
                  <div key={key}>
                    <Label htmlFor={`extract-${key}`}>{label}</Label>
                    {key === "serviceDetails" ? (
                      <Textarea
                        id={`extract-${key}`}
                        value={fields[key]}
                        maxLength={2000}
                        onChange={(event) =>
                          setFields((current) =>
                            current ? { ...current, [key]: event.target.value } : current
                          )
                        }
                      />
                    ) : (
                      <input
                        id={`extract-${key}`}
                        value={fields[key]}
                        maxLength={key === "amountMyr" ? 20 : 200}
                        onChange={(event) =>
                          setFields((current) =>
                            current ? { ...current, [key]: event.target.value } : current
                          )
                        }
                        className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                      />
                    )}
                  </div>
                ))}
                <p className="text-sm text-slate-600">
                  <strong>Confidence:</strong> {result.fields.confidence}
                </p>
                <p className="text-sm text-slate-600">
                  <strong>Uncertainty:</strong> {result.fields.uncertainty}
                </p>
              </>
            ) : null}
          </div>
        ) : null}
      </Card>
    </div>
  );
}