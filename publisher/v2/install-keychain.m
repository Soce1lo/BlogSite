#import <Foundation/Foundation.h>
#import <Security/Security.h>

enum { Missing = 4, Failure = 5, InputLimit = 65536 };

int main(void) {
  @autoreleasepool {
    NSFileHandle *stdinFile = [NSFileHandle fileHandleWithStandardInput];
    NSMutableData *input = [NSMutableData data];
    while (input.length < InputLimit) {
      NSData *chunk = [stdinFile readDataUpToLength:InputLimit - input.length error:nil];
      if (chunk == nil) return Failure;
      if (chunk.length == 0) break;
      [input appendData:chunk];
    }
    if (input.length >= InputLimit) return Failure;
    id request = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
    if (![request isKindOfClass:NSDictionary.class]) return Failure;
    NSString *operation = request[@"operation"];
    NSString *account = request[@"account"];
    if (![operation isKindOfClass:NSString.class] || ![account isKindOfClass:NSString.class]) return Failure;
    NSRegularExpression *pattern = [NSRegularExpression
      regularExpressionWithPattern:@"\\A[A-Za-z0-9][A-Za-z0-9_:-]{0,239}\\z" options:0 error:nil];
    if ([pattern firstMatchInString:account options:0 range:NSMakeRange(0, account.length)] == nil) return Failure;
    if ([operation isEqualToString:@"selftest"]) return 0;

    // Keep a short-process RPC from prompting for an unlock or changing Keychain permissions.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    if (SecKeychainSetUserInteractionAllowed(false) != errSecSuccess) return Failure;
#pragma clang diagnostic pop
    NSDictionary *query = @{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: @"com.soce1lo.blogsite.publisher.v2",
      (__bridge id)kSecAttrAccount: account,
    };
    OSStatus status;
    if ([operation isEqualToString:@"get"]) {
      NSMutableDictionary *search = [query mutableCopy];
      search[(__bridge id)kSecReturnData] = @YES;
      CFTypeRef found = NULL;
      status = SecItemCopyMatching((__bridge CFDictionaryRef)search, &found);
      if (status == errSecItemNotFound) return Missing;
      if (status != errSecSuccess || found == NULL) return Failure;
      NSData *value = CFBridgingRelease(found);
      if (![value isKindOfClass:NSData.class] || value.length > 8192) return Failure;
      return [[NSFileHandle fileHandleWithStandardOutput] writeData:value error:nil] ? 0 : Failure;
    }
    if ([operation isEqualToString:@"set"]) {
      NSString *value = request[@"value"];
      if (![value isKindOfClass:NSString.class]) return Failure;
      NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
      if (data.length == 0 || data.length > 8192) return Failure;
      NSDictionary *attributes = @{ (__bridge id)kSecValueData: data };
      status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
      if (status == errSecItemNotFound) {
        NSMutableDictionary *item = [query mutableCopy];
        [item addEntriesFromDictionary:attributes];
        status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
      }
      return status == errSecSuccess ? 0 : Failure;
    }
    if ([operation isEqualToString:@"delete"]) {
      status = SecItemDelete((__bridge CFDictionaryRef)query);
      return status == errSecSuccess || status == errSecItemNotFound ? 0 : Failure;
    }
    return Failure;
  }
}
