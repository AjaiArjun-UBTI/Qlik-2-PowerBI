import { writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { buildPbipZip } from './pbipExport.mjs'

const sample = {
  app: {
    title: 'Test App',
    name: 'test-app',
    source: '//localhost:4848/app/test-app.qvf',
  },
  sectionId: 'tables',
  metadata: {
    tables: [
      {
        id: 't1',
        name: 'Customers',
        fieldCount: 3,
        rowCount: 2,
        fields: ['CustomerID', 'Name', 'Country'],
        logic: 'LOAD * INLINE [CustomerID, Name, Country];',
        columnTypes: ['int64', 'string', 'string'],
        rows: [
          ['1', 'Alice', 'USA'],
          ['2', 'Bob', 'Canada'],
        ],
        json: {},
      },
    ],
    measures: [],
    relationships: [],
    visuals: [],
  },
}

const outPath = path.resolve('server', 'debug-test-output.pbip')
const buf = await buildPbipZip(sample)
writeFileSync(outPath, buf)
console.log('wrote', outPath, buf.length)

const zip = await JSZip.loadAsync(buf)
for (const fileName of Object.keys(zip.files)) {
  const file = zip.files[fileName]
  const nameBytes = Buffer.from(fileName, 'utf8')
  const contentBuf = file.dir ? Buffer.alloc(0) : await file.async('nodebuffer')
  const maxName = Math.max(...nameBytes)
  const maxContent = contentBuf.length > 0 ? Math.max(...contentBuf) : 0
  console.log('ENTRY', fileName)
  console.log('  dir', file.dir, 'size', contentBuf.length, 'maxNameByte', maxName, 'maxContentByte', maxContent)
  if (maxName > 127) console.log('  name bytes', Array.from(nameBytes))
  if (maxContent > 127) console.log('  content sample', Array.from(contentBuf.slice(0, 32)))
}
const maxAll = Math.max(...buf)
console.log('MAX ARCHIVE BYTE', maxAll)
const minAll = Math.min(...buf)
console.log('MIN ARCHIVE BYTE', minAll)
const highBytes = buf.filter((b) => b > 127)
console.log('TOTAL HIGH BYTES IN ARCHIVE', highBytes.length)
