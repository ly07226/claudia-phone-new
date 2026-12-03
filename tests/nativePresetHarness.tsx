import React from 'react';
import {createRoot} from 'react-dom/client';
import {ChatPresetEditor} from '../src/ChatPresetEditor';
export function mount(host:HTMLElement){function Harness(){const [id,setId]=React.useState('');return <ChatPresetEditor selected={id} onSelect={async value=>{setId(value);}}/>;}createRoot(host).render(<Harness/>);}
