import {StrictMode} from 'react';import {createRoot} from 'react-dom/client';import '@fontsource-variable/geist';import './studio.css';
const root=createRoot(document.getElementById('root')!);
if(__GATEWAY_BUILD__)void import('./gateway-app').then(({GatewayApp})=>root.render(<StrictMode><GatewayApp/></StrictMode>));else void import('./app').then(({App})=>root.render(<StrictMode><App/></StrictMode>));
