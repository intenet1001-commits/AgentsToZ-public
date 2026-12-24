import {createRoot} from 'react-dom/client';
import {ScreenViewerApp} from '../../src/ScreenViewerApp';
import {parseScreenViewerWindow} from '../../src/screenViewerWindow';

const route = parseScreenViewerWindow(location.search);
if (!route) throw Error('Invalid fixture route');
createRoot(document.querySelector('main')!).render(<ScreenViewerApp route={route}/>);
