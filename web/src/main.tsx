import { QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp, ConfigProvider } from 'antd';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { queryClient } from './api';
import { Root } from './Root';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider
      theme={{
        token: { colorPrimary: '#0b6a73', colorLink: '#0b6a73', colorError: '#b3372b', colorSuccess: '#2b7a4b', colorWarning: '#8f5f0c', colorInfo: '#0b6a73', colorSuccessBg: '#e4f2ea', colorSuccessBorder: '#b5d8c4', colorWarningBg: '#fbf1dc', colorWarningBorder: '#e6cb93', colorInfoBg: '#e2f0f1', colorInfoBorder: '#aed3d6', colorErrorBg: '#fbeae8', colorErrorBorder: '#eebfba', colorText: '#17282c', colorTextSecondary: '#55696e', colorBorder: '#c3d0d3', colorBorderSecondary: '#dde6e8', borderRadius: 4, fontFamily: "'Public Sans Variable', system-ui, sans-serif", fontSize: 14, controlHeight: 36 },
        components: { Table: { headerBg: '#eff3f4', headerColor: '#33484d', headerSplitColor: 'transparent', cellPaddingBlock: 11, rowHoverBg: '#f5f8f8' }, Tag: { borderRadiusSM: 3 } },
      }}
    >
      <AntApp>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <Root />
          </BrowserRouter>
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
);
