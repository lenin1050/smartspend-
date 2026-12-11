import { Tabs } from 'expo-router';
import React from 'react';

export default function TabLayout(): React.JSX.Element {
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarStyle: { display: 'none' } }}>
      <Tabs.Screen name="dashboard" />
      <Tabs.Screen name="sms" />
      <Tabs.Screen name="bills" />
      <Tabs.Screen name="coach" />
    </Tabs>
  );
}
