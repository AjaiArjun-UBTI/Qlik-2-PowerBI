import { writeFileSync } from 'node:fs'
import path from 'node:path'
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
    measures: [
      {
        id: 'm1',
        title: 'Total Sales',
        expression: 'Sum(Sales)',
        daxExpression: 'SUM(Sales[Amount])',
        tags: [],
        json: {},
      },
    ],
    relationships: [],
    visuals: [],
  },
}

const buffer = await buildPbipZip(sample)
const outputPath = path.resolve('server', 'test-output.pbip')
writeFileSync(outputPath, buffer)
console.log('Generated', outputPath, 'size', buffer.length)
