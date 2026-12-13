import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { installResponsiveTables } from './utils/responsiveTables';
import { installSortableTables } from './utils/sortableTables';

installResponsiveTables();
installSortableTables();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
