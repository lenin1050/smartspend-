import { Stack } from 'expo-router';
import React from 'react';
import { AppDataProvider } from '../context/AppDataContext';
import { ThemeProvider } from '../theme/ThemeProvider';

export default function RootLayout(): React.JSX.Element {
  return (
    <AppDataProvider>
      <ThemeProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </ThemeProvider>
    </AppDataProvider>
  );
}
