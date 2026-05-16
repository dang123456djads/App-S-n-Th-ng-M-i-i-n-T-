// ScreenWrapper.js
import { SafeAreaView } from "react-native-safe-area-context";

const ScreenWrapper = ({ children }) => {
  return (
    <SafeAreaView style={{ flex: 1, paddingHorizontal: 16 }} edges={[ 'left', 'right']}>
      {children}
    </SafeAreaView>
  );
};

export default ScreenWrapper;