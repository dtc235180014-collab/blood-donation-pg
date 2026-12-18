require('dotenv').config();
const express = require('express');
const path = require('path');
const getDb = require('./src/dataAccess/db');
const routes = require('./src/presentation/routes');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', routes);

getDb()
  .then(() => {
    app.listen(PORT, () => console.log(`Server chạy tại http://localhost:${PORT}`));
  })
  .catch(err => {
    console.error('Lỗi kết nối PostgreSQL:', err);
    process.exit(1);
  });