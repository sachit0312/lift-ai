import React, { Suspense } from 'react';
import { View, ActivityIndicator, StyleSheet, TouchableOpacity, Text } from 'react-native';
import { createBottomTabNavigator, type BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { colors, fontSize } from '../theme';
// Workout is the default tab — keep eager so cold-start renders the first frame immediately.
import WorkoutScreen from '../screens/WorkoutScreen';
import TemplatesScreen from '../screens/TemplatesScreen';
import TemplateDetailScreen from '../screens/TemplateDetailScreen';
import ExercisePickerScreen from '../screens/ExercisePickerScreen';

// Lazy: these tabs pull heavy transitive deps (chart-kit, etc.) that don't need
// to parse at boot. React.lazy with a Suspense fallback shifts the cost to first
// activation of each tab.
const HistoryScreen = React.lazy(() => import('../screens/HistoryScreen'));
const ProfileScreen = React.lazy(() => import('../screens/ProfileScreen'));
const ExercisesScreen = React.lazy(() => import('../screens/ExercisesScreen'));

function TabScreenFallback() {
  return (
    <View style={fallbackStyles.center}>
      <ActivityIndicator color={colors.primary} />
    </View>
  );
}

const fallbackStyles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
});

// Wrap a lazy screen with Suspense so each tab can be loaded independently.
// React Navigation's tab routes mount the component eagerly when the tab is
// selected; Suspense yields a fallback frame while the chunk parses.
function lazyTabScreen<P extends object>(Component: React.LazyExoticComponent<React.ComponentType<P>>): React.ComponentType<P> {
  const LazyTabScreen = function LazyTabScreen(props: P) {
    return (
      <Suspense fallback={<TabScreenFallback />}>
        <Component {...props} />
      </Suspense>
    );
  };
  // displayName helps with React DevTools and error boundaries
  const inner = (Component as { displayName?: string; name?: string }).displayName ?? 'Tab';
  LazyTabScreen.displayName = `LazyTab(${inner})`;
  return LazyTabScreen;
}

const HistoryTab = lazyTabScreen(HistoryScreen);
const ProfileTab = lazyTabScreen(ProfileScreen);
const ExercisesTab = lazyTabScreen(ExercisesScreen);

export type TemplatesStackParamList = {
  TemplatesList: undefined;
  TemplateDetail: { templateId: string; templateName: string };
  ExercisePicker: { templateId: string };
};

type Tabs = {
  Workout: { startTemplate?: { id: string; requestId: string } } | undefined;
  Templates: undefined;
  Exercises: undefined;
  History: undefined;
  Profile: undefined;
};
const Tab = createBottomTabNavigator<Tabs>();
const Stack = createNativeStackNavigator<TemplatesStackParamList>();

function TrainTab({ navigation, route }: BottomTabScreenProps<Tabs, 'Workout'>) {
  return <WorkoutScreen
    startTemplateRequest={route.params?.startTemplate}
    onStartTemplateHandled={() => navigation.setParams({ startTemplate: undefined })}
    onOpenRoutines={() => navigation.navigate('Templates')}
    onOpenAccount={() => navigation.navigate('Profile')}
  />;
}

function BackToTrain({ onPress }: { onPress: () => void }) {
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back to Train" testID="back-to-train"
    onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 8 }}>
    <Ionicons name="chevron-back" color={colors.primary} size={20} />
    <Text style={{ color: colors.primary }}>Train</Text>
  </TouchableOpacity>;
}

function TemplatesStack({ navigation }: BottomTabScreenProps<Tabs, 'Templates'>) {
  return (
    <Stack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
        headerTitleStyle: { fontSize: fontSize.lg },
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen
        name="TemplatesList"
        component={TemplatesScreen}
        options={{ title: '', headerLeft: () => <BackToTrain onPress={() => navigation.navigate('Workout')} /> }}
      />
      <Stack.Screen
        name="TemplateDetail"
        component={TemplateDetailScreen}
        options={{ title: 'Routine' }}
      />
      <Stack.Screen
        name="ExercisePicker"
        component={ExercisePickerScreen}
        options={{ title: 'Add exercise' }}
      />
    </Stack.Navigator>
  );
}

const tabIcon = (route: string, focused: boolean): keyof typeof Ionicons.glyphMap => {
  const icons: Record<string, [keyof typeof Ionicons.glyphMap, keyof typeof Ionicons.glyphMap]> = {
    Workout: ['barbell', 'barbell-outline'],
    Templates: ['documents', 'documents-outline'],
    Exercises: ['fitness', 'fitness-outline'],
    History: ['trending-up', 'trending-up-outline'],
    Profile: ['person', 'person-outline'],
  };
  const [active, inactive] = icons[route] ?? ['ellipse', 'ellipse-outline'];
  return focused ? active : inactive;
};

export default function TabNavigator() {
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarIcon: ({ focused, size }) => (
          <Ionicons
            name={tabIcon(route.name, focused)}
            size={size}
            color={focused ? colors.primary : colors.textMuted}
          />
        ),
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: {
          backgroundColor: colors.background,
          borderTopColor: colors.border,
          borderTopWidth: 1,
        },
        tabBarLabelStyle: {
          fontSize: fontSize.xs,
        },
      })}
    >
      <Tab.Screen name="Workout" component={TrainTab} options={{ title: 'Train', tabBarButtonTestID: 'tab-train' }} />
      <Tab.Screen name="Templates" component={TemplatesStack} options={{
        tabBarButton: () => null, tabBarItemStyle: { display: 'none' }, tabBarStyle: { display: 'none' }, popToTopOnBlur: true,
      }} />
      <Tab.Screen name="Exercises" component={ExercisesTab} options={{ tabBarButtonTestID: 'tab-exercises' }} />
      <Tab.Screen name="History" component={HistoryTab} options={{ title: 'Progress', tabBarButtonTestID: 'tab-progress' }} />
      <Tab.Screen name="Profile" component={ProfileTab} options={({ navigation }) => ({
        headerShown: true, title: 'Account', headerTintColor: colors.text, headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background },
        headerLeft: () => <BackToTrain onPress={() => navigation.navigate('Workout')} />,
        tabBarButton: () => null, tabBarItemStyle: { display: 'none' }, tabBarStyle: { display: 'none' },
      })} />
    </Tab.Navigator>
  );
}
