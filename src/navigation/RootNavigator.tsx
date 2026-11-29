import React from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useAuth } from '../contexts/AuthContext';
import TabNavigator from './TabNavigator';
import LoginScreen from '../screens/LoginScreen';
import SignupScreen from '../screens/SignupScreen';
import { colors, layout, spacing, fontSize } from '../theme';
import { isSampleProfile } from '../services/sampleProfile';

export type AuthStackParamList = {
  Login: undefined;
  Signup: undefined;
};

const Stack = createNativeStackNavigator<AuthStackParamList>();

export default function RootNavigator() {
  const { session, authPhase, loadFailed, retry } = useAuth();

  if (authPhase !== 'ready') {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background }}>
        {loadFailed ? <>
          <Text style={{ color: colors.text, fontSize: fontSize.lg }}>Couldn't load your workouts</Text>
          <TouchableOpacity style={{ minHeight: layout.touchMin, padding: spacing.md }} onPress={retry} accessibilityRole="button">
            <Text style={{ color: colors.primaryLight }}>Try again</Text>
          </TouchableOpacity>
        </> : <ActivityIndicator size="large" color={colors.primary} />}
      </View>
    );
  }

  if (!session && !isSampleProfile) {
    return (
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Login" component={LoginScreen} />
        <Stack.Screen name="Signup" component={SignupScreen} />
      </Stack.Navigator>
    );
  }

  return <TabNavigator />;
}
