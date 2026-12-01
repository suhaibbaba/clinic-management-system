import { LOOKUP_LIST } from "@clinic/shared";
import { useEffect, useState, type JSX } from "react";
import { useTranslation } from "react-i18next";
import { Button, FormField, Modal, Select, Textarea } from "@clinic/ui";
import { usePatientVisits } from "@web/modules/patients/queries";
import { formatDateTime } from "@web/shared/lib/format";
import { useLookupOptions } from "@web/shared/queries/lookups";
import { ellipsis } from "@web/i18n/ellipsis";

export interface ImagingUploadDetails {
  readonly type: string | null;
  readonly visitId: string | null;
  readonly note: string | null;
}

export function ImagingUploadModal({
  patientId,
  file,
  isUploading,
  onCancel,
  onUpload,
}: {
  readonly patientId: string;
  readonly file: File | null;
  readonly isUploading: boolean;
  readonly onCancel: () => void;
  readonly onUpload: (details: ImagingUploadDetails) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const types = useLookupOptions(LOOKUP_LIST.ATTACHMENT_TYPE);
  const visits = usePatientVisits(patientId);

  const [type, setType] = useState("");
  const [visitId, setVisitId] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (file) {
      setType("");
      setVisitId("");
      setNote("");
    }
  }, [file]);

  return (
    <Modal
      data-testid="imaging-upload-modal"
      open={file !== null}
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
      title="imaging.detailsTitle"
      footer={
        <>
          <Button variant="secondary" data-testid="imaging-upload-cancel" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="imaging-upload-save"
            isLoading={isUploading}
            aria-disabled={isUploading || undefined}
            onClick={() => {
              if (!isUploading) {
                onUpload({
                  type: type === "" ? null : type,
                  visitId: visitId === "" ? null : visitId,
                  note: note.trim() === "" ? null : note.trim(),
                });
              }
            }}
          >
            {isUploading ? ellipsis(t("imaging.uploading")) : t("imaging.upload")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p data-testid="imaging-upload-filename" className="truncate text-value text-ink">
          {file?.name}
        </p>

        <FormField label="imaging.type" htmlFor="imaging-type">
          <Select
            id="imaging-type"
            data-testid="imaging-field-type"
            value={type}
            placeholder={t("imaging.typePlaceholder")}
            onChange={(event) => setType(event.target.value)}
            options={types}
          />
        </FormField>

        <FormField label="imaging.visit" htmlFor="imaging-visit">
          <Select
            id="imaging-visit"
            data-testid="imaging-field-visit"
            value={visitId}
            placeholder={t("imaging.visitPlaceholder")}
            onChange={(event) => setVisitId(event.target.value)}
            options={(visits.data ?? []).map((visit) => ({
              value: visit.id,
              label: formatDateTime(visit.visitDate),
            }))}
          />
        </FormField>

        <FormField label="imaging.note" htmlFor="imaging-note">
          <Textarea
            id="imaging-note"
            data-testid="imaging-field-note"
            rows={3}
            maxLength={1000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
      </div>
    </Modal>
  );
}
