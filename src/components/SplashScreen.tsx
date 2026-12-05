import React from 'react';
import { LoadingScreen } from './LoadingScreen';

/** eChat opening screen: the green logo on white (dark in Dark Mode) + "from Eworld (LEK GOD)". Nothing else. */
export const SplashScreen: React.FC<{ leaving?: boolean }> = ({ leaving = false }) => <LoadingScreen leaving={leaving} />;
