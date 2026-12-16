import {test} from 'node:test';
import assert from 'node:assert/strict';
import {documentResponseHeaders,sourceDocumentFilename,sourceDocumentSelect} from '../documents.mjs';

test('source document filenames are safe PDF names',()=>{
 assert.equal(sourceDocumentFilename('../../private form?.pdf'),'private_form_.pdf');
 assert.equal(sourceDocumentFilename('form'),'form.pdf');
 const headers=documentResponseHeaders('original form.pdf',1234);
 assert.equal(headers['Content-Type'],'application/pdf');
 assert.equal(headers['Content-Length'],'1234');
 assert.equal(headers['Cache-Control'],'private, no-store');
 assert.match(headers['Content-Disposition'],/^inline; filename="/);
});

test('source detail projection never selects document bytes',()=>{
 const sql=sourceDocumentSelect();
 assert.match(sql,/document_available/);
 assert.doesNotMatch(sql,/s\.document_bytes\s*[,)]/);
});
