import React from 'react';
import { LoadingScreen } from './LoadingScreen';

/** Echat opening screen: the official logo on white + "Connecting to Echat..." (same as every loading screen). */
export const SplashScreen: React.FC<{ leaving?: boolean }> = ({ leaving = false }) => <LoadingScreen leaving={leaving} />;
