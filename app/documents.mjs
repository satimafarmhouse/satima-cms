export const sourceDocumentFields = [
  'id','farmer_id','document_name','document_sha256','first_page','last_page',
  'raw_transcription','imported_at','document_filename','document_content_type',
  'document_size_bytes','document_attached_at'
];

export function sourceDocumentSelect(alias='s') {
  return sourceDocumentFields.map(field =>
    `${alias}.${field}${field === 'document_size_bytes' ? '::int' : ''}`
  ).join(', ')+`, EXISTS (SELECT 1 FROM farmer_registration_sources d WHERE d.document_sha256=${alias}.document_sha256 AND d.document_bytes IS NOT NULL) AS document_available`;
}

export function sourceDocumentFilename(value, fallback='registration-form.pdf') {
  const filename=String(value||fallback).replace(/[^A-Za-z0-9._-]+/g,'_').replace(/^[._-]+/,'').slice(0,120);
  return filename.toLowerCase().endsWith('.pdf') ? filename : `${filename||'registration-form'}.pdf`;
}

export function documentResponseHeaders(filename,size) {
  if(!Number.isInteger(size)||size<1)throw new Error('Original registration form is not attached.');
  return {
    'Content-Type':'application/pdf',
    'Content-Length':String(size),
    'Content-Disposition':`inline; filename="${sourceDocumentFilename(filename)}"`,
    'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer'
  };
}
