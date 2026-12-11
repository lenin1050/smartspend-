import { Stack } from 'expo-router';
import React from 'react';
import { AppDataProvider } from '../context/AppDataContext';

export default function RootLayout(): React.JSX.Element {
  return (
    <AppDataProvider>
      <Stack screenOptions={{ headerShown: false }} />
    </AppDataProvider>
  );
}
